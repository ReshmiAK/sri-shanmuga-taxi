// Document uploads (driver photo, licence, RC, insurance). The file is sent as the raw request body.
const express = require('express');
const { HttpError } = require('../utils');

const FILE_TYPES = {
  'image/jpeg': (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/png': (b) => b.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])),
  'application/pdf': (b) => b.subarray(0, 4).toString('latin1') === '%PDF',
};
const rawFile = express.raw({ type: Object.keys(FILE_TYPES), limit: '3mb' });

// Validates an uploaded document (the raw file body) and returns { mime, body }.
function uploadedFile(req) {
  const mime = (req.headers['content-type'] || '').split(';')[0].trim();
  const body = req.body;
  if (!FILE_TYPES[mime] || !Buffer.isBuffer(body) || !body.length) throw new HttpError(400, 'Send a JPG, PNG or PDF file');
  if (!FILE_TYPES[mime](body)) throw new HttpError(400, 'The file content does not match its type');
  return { mime, body };
}

module.exports = { rawFile, uploadedFile };
