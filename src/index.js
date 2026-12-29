import { startServer, getLanAddresses } from './server.js';

const port = Number(process.env.PORT || 3000);
const httpsPort = process.env.HTTPS_PORT ? Number(process.env.HTTPS_PORT) : undefined;
const host = process.env.HOST || '0.0.0.0';

const app = await startServer({ port, httpsPort, host });
const addresses = getLanAddresses();
if (addresses.length === 0) addresses.push('localhost');

console.log('Breaker mapper is running.');
console.log(`  Main laptop (guided run):           http://localhost:${app.port}/`);
for (const address of addresses) {
  console.log(`  Devices with Chrome or Edge:        https://${address}:${app.httpsPort}/device`);
  console.log(`  iPhones and other browsers:         http://${address}:${app.port}/device`);
}
console.log('');
console.log('The https address first shows a warning, because this laptop made its own certificate.');
console.log('Choose "Advanced", then "Proceed".');
