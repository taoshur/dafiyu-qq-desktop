'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const dns = require('node:dns');
const https = require('node:https');
const zlib = require('node:zlib');

const url = 'https://wa.qq.com/qgif-web-permanent/sysemoji/v1/singleres/354_base_1712825561.zip';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');

function archive(bytes, method = 8, size = bytes.length) {
  const compressed = method === 8 ? zlib.deflateRawSync(bytes) : bytes;
  const name = Buffer.from('354/png/354.png');
  const local = Buffer.alloc(30);
  const central = Buffer.alloc(46);
  const end = Buffer.alloc(22);
  local.writeUInt32LE(0x04034b50);
  local.writeUInt16LE(method, 8);
  local.writeUInt32LE(zlib.crc32(bytes), 14);
  local.writeUInt32LE(compressed.length, 18);
  local.writeUInt32LE(size, 22);
  local.writeUInt16LE(name.length, 26);
  central.writeUInt32LE(0x02014b50);
  local.copy(central, 6, 4);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + name.length, 12);
  end.writeUInt32LE(local.length + name.length + compressed.length, 16);
  return Buffer.concat([local,name,compressed,central,name,end]);
}

test('QQ system face downloads validate the inner image and preserve ordinary media rules', async t => {
  let body = archive(png), redirect, attempts = 0;
  t.mock.method(dns.promises, 'lookup', async () => [
    {address:'1.1.1.1',family:4}, {address:'1.0.0.1',family:4}
  ]);
  t.mock.method(https, 'request', (options, receive) => {
    const req = new EventEmitter();
    req.destroy = () => {};
    req.end = () => {
      attempts++;
      assert.equal(options.rejectUnauthorized, true);
      if (attempts === 1) {
        assert.equal(options.servername, 'wa.qq.com');
        assert.ok(options.timeout <= 1200);
        return req.emit('error', new Error('TLS disconnected'));
      }
      const res = new EventEmitter();
      res.destroy = () => {};
      res.statusCode = redirect ? 302 : 200;
      res.headers = {location:redirect};
      redirect = undefined;
      receive(res);
      if (res.statusCode === 200) {
        res.emit('data',body);
        res.emit('end');
      }
    };
    return req;
  });
  const {safeFetchBuffer,unzipSingleImage} = await import('../vendor/qq-bridge/src/safe-fetch.js');
  const image = await safeFetchBuffer(url);
  assert.equal(attempts, 2);
  assert.equal(image.contentType, 'image/png');
  assert.deepEqual(image.buffer, png);
  body = archive(png, 0);
  assert.deepEqual((await safeFetchBuffer(url)).buffer, png);
  await assert.rejects(safeFetchBuffer(url.replace('wa.qq.com','other.example')), /有效图片/);
  await assert.rejects(safeFetchBuffer(url.replace('354_base_', 'other_')), /有效图片/);
  redirect = 'https://other.example/354.png';
  await assert.rejects(safeFetchBuffer(url), /有效图片/);
  redirect = 'http://wa.qq.com/image';
  await assert.rejects(safeFetchBuffer(url), /HTTPS/);
  body = archive(Buffer.from('not a real image'));
  await assert.rejects(safeFetchBuffer(url), /有效图片/);
  body = archive(Buffer.concat([png,Buffer.alloc(24000)]),8,png.length);
  assert.equal(unzipSingleImage(body,512),null);
  await assert.rejects(safeFetchBuffer(url,512), /有效图片/);
  body = png;
  assert.deepEqual((await safeFetchBuffer(url)).buffer,png);
});
