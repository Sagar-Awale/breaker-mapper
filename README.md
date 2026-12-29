# Breaker mapper

**Problem:** Fuse boxes are often unlabelled or labelled wrongly. Homeowners and renters end up flipping switches and walking from room to room to find the right one.

**Solution:** Plug phones and laptops into sockets around the home, then flip the breakers one at a time. Each device reports when it loses power, so the map builds itself.

## How to run it

Requires Node.js 20 or later (no external dependencies).

```bash
npm start
```

1. Open the **Main laptop** URL printed in the terminal (default `http://localhost:3000/`) on the laptop running the server.
2. On each phone or laptop plugged into a socket around the home, open the address shown on the main laptop, enter its room and socket name, and tap **Join run**. Keep the page open.
   - **Chrome or Edge:** use the `https` address (for example `https://192.168.x.x:3443/device`). The device then reports by itself.
   - **iPhone, iPad, Safari or Firefox:** use the `http` address (for example `http://192.168.x.x:3000/device`). These browsers don't show the battery to a page, so you tap a button when the power goes.
3. Read and acknowledge the safety note on the main laptop, then follow the guided run one breaker at a time.
4. When finished, open the printable map (`/map`) and print it to keep by the fuse box.

**About the browser warning:** the `https` address first shows "Your connection is not private". Browsers only let a page read the battery over `https`, so the laptop makes its own certificate each time it starts. Choose **Advanced**, then **Proceed**. Do this only for the address shown on your own laptop.

To use other ports, set `PORT` and `HTTPS_PORT` (by default `PORT` + 443).

### Run the tests

```bash
npm test
```
