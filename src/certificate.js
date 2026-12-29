import crypto from 'node:crypto';
import net from 'node:net';

const DAY_MS = 24 * 60 * 60 * 1000;

// Object identifiers, already DER-encoded.
const OID = {
  ecdsaWithSha256: Buffer.from('06082a8648ce3d040302', 'hex'),
  commonName: Buffer.from('0603550403', 'hex'),
  subjectAltName: Buffer.from('0603551d11', 'hex'),
  extendedKeyUsage: Buffer.from('0603551d25', 'hex'),
  serverAuth: Buffer.from('06082b06010505070301', 'hex'),
};

/** Encode one DER value: a tag, the length of the content, then the content. */
function der(tag, ...parts) {
  const content = Buffer.concat(parts);
  const size = content.length;
  const length = size < 128 ? [size] : size < 256 ? [0x81, size] : [0x82, size >> 8, size & 0xff];
  return Buffer.concat([Buffer.from([tag, ...length]), content]);
}

const sequence = (...parts) => der(0x30, ...parts);
const utcTime = (ms) =>
  der(0x17, Buffer.from(new Date(ms).toISOString().replace(/[-:T]|\.\d+/g, '').slice(2)));

/**
 * Create a short-lived self-signed certificate for this computer's addresses.
 *
 * Browsers only let a page read the battery over https, and no public authority
 * issues certificates for a home Wi-Fi address. The key is made at start-up and
 * kept in memory only.
 */
export function createCertificate(addresses, { now = Date.now(), days = 30 } = {}) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });

  const serial = crypto.randomBytes(16);
  serial[0] = (serial[0] & 0x3f) | 0x40; // Positive, without a leading zero.

  const algorithm = sequence(OID.ecdsaWithSha256);
  const name = sequence(
    der(0x31, sequence(OID.commonName, der(0x0c, Buffer.from('Breaker mapper'))))
  );
  const altNames = ['localhost', '127.0.0.1', ...addresses].map((address) =>
    net.isIPv4(address)
      ? der(0x87, Buffer.from(address.split('.').map(Number)))
      : der(0x82, Buffer.from(address))
  );

  const body = sequence(
    der(0xa0, der(0x02, Buffer.from([2]))), // Version 3
    der(0x02, serial),
    algorithm,
    name,
    sequence(utcTime(now - DAY_MS), utcTime(now + days * DAY_MS)),
    name,
    publicKey.export({ type: 'spki', format: 'der' }),
    der(
      0xa3,
      sequence(
        sequence(OID.subjectAltName, der(0x04, sequence(...altNames))),
        sequence(OID.extendedKeyUsage, der(0x04, sequence(OID.serverAuth)))
      )
    )
  );
  const signature = crypto.sign('sha256', body, privateKey);
  const certificate = sequence(body, algorithm, der(0x03, Buffer.from([0]), signature));

  return {
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    cert: `-----BEGIN CERTIFICATE-----\n${certificate
      .toString('base64')
      .replace(/.{64}(?=.)/g, '$&\n')}\n-----END CERTIFICATE-----\n`,
  };
}
