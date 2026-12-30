'use strict';

const { contextBridge } = require('electron');

contextBridge.exposeInMainWorld('m500Desktop', {
  isDesktop: true,
  platform: process.platform,
  arch: process.arch,
});
