import dgram from 'node:dgram';

export interface MdnsDiscoveredEntry {
  ip: string;
  serviceName: string;
}

const MDNS_ADDR = '224.0.0.251';
const MDNS_PORT = 5353;
const PRINTER_SERVICE_RE = /cxswbox|creality|moonraker|klipper|octoprint|fluidd|mainsail/i;

function buildDnsSdQuery(): Buffer {
  // Query PTR _services._dns-sd._udp.local. (RFC 6762, matching CrealityPrint cxmdns.cpp)
  const labels = ['_services', '_dns-sd', '_udp', 'local'];
  const parts: Buffer[] = [
    Buffer.from([
      0x00, 0x00, // Transaction ID: 0
      0x00, 0x00, // Flags: standard query
      0x00, 0x01, // QDCOUNT: 1
      0x00, 0x00, // ANCOUNT: 0
      0x00, 0x00, // NSCOUNT: 0
      0x00, 0x00, // ARCOUNT: 0
    ]),
  ];
  for (const label of labels) {
    const b = Buffer.from(label, 'ascii');
    parts.push(Buffer.from([b.length]), b);
  }
  parts.push(
    Buffer.from([
      0x00, // root terminator
      0x00, 0x0c, // QTYPE: PTR (12)
      0x00, 0x01, // QCLASS: IN (1)
    ])
  );
  return Buffer.concat(parts);
}

function readDnsName(buf: Buffer, startOffset: number): { name: string; nextOffset: number } | null {
  const labels: string[] = [];
  let offset = startOffset;
  let nextOffset = -1;
  let jumped = false;
  let hops = 0;

  while (offset < buf.length && hops < 32) {
    hops += 1;
    const len = buf[offset];
    if (len === 0) {
      if (!jumped) nextOffset = offset + 1;
      break;
    }
    if ((len & 0xc0) === 0xc0) {
      if (offset + 1 >= buf.length) return null;
      const ptr = ((len & 0x3f) << 8) | buf[offset + 1];
      if (!jumped) nextOffset = offset + 2;
      offset = ptr;
      jumped = true;
      continue;
    }
    if (offset + 1 + len > buf.length) return null;
    labels.push(buf.subarray(offset + 1, offset + 1 + len).toString('utf8'));
    offset += 1 + len;
  }

  if (hops >= 32 || nextOffset === -1) return null;
  return { name: labels.join('.'), nextOffset };
}

function parsePtrAnswers(buf: Buffer): string[] {
  if (buf.length < 12) return [];
  const flags = buf.readUInt16BE(2);
  if ((flags & 0x8000) === 0) return []; // must be a response

  const qdCount = buf.readUInt16BE(4);
  const anCount = buf.readUInt16BE(6);
  const arCount = buf.readUInt16BE(10);
  let offset = 12;

  for (let i = 0; i < qdCount; i++) {
    const qname = readDnsName(buf, offset);
    if (!qname || qname.nextOffset + 4 > buf.length) return [];
    offset = qname.nextOffset + 4;
  }

  const names: string[] = [];
  const totalRecords = Math.min(anCount + arCount, 64);
  for (let i = 0; i < totalRecords; i++) {
    const rname = readDnsName(buf, offset);
    if (!rname || rname.nextOffset + 10 > buf.length) break;
    offset = rname.nextOffset;
    const rtype = buf.readUInt16BE(offset);
    const rdlength = buf.readUInt16BE(offset + 8);
    offset += 10;
    if (offset + rdlength > buf.length) break;

    if (rtype === 12) {
      // PTR record
      const target = readDnsName(buf, offset);
      if (target?.name) names.push(target.name);
    }
    offset += rdlength;
  }

  return names;
}

export function discoverMdnsPrinters(timeoutMs = 1200): Promise<MdnsDiscoveredEntry[]> {
  return new Promise((resolve) => {
    const found = new Map<string, MdnsDiscoveredEntry>();
    let closed = false;
    let socket: dgram.Socket | null = null;

    const finish = () => {
      if (closed) return;
      closed = true;
      try {
        socket?.close();
      } catch {
        // ignore close errors
      }
      resolve(Array.from(found.values()));
    };

    try {
      socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    } catch {
      resolve([]);
      return;
    }

    const timer = setTimeout(finish, timeoutMs);

    socket.on('error', () => {
      clearTimeout(timer);
      finish();
    });

    socket.on('message', (msg, rinfo) => {
      const answers = parsePtrAnswers(msg);
      for (const name of answers) {
        if (PRINTER_SERVICE_RE.test(name)) {
          const key = `${rinfo.address}|${name}`;
          if (!found.has(key)) {
            found.set(key, { ip: rinfo.address, serviceName: name });
          }
        }
      }
    });

    socket.bind(0, () => {
      if (closed || !socket) return;
      try {
        socket.setMulticastTTL(2);
        const query = buildDnsSdQuery();
        socket.send(query, MDNS_PORT, MDNS_ADDR, (err) => {
          if (err) {
            clearTimeout(timer);
            finish();
          }
        });
      } catch {
        clearTimeout(timer);
        finish();
      }
    });
  });
}
