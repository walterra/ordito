import test from "node:test";
import assert from "node:assert/strict";
import { createDemoServer } from "../server.mjs";

test("the development server is importable and can listen on an ephemeral port", async (t) => {
  const server = createDemoServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const { port } = server.address();
  const page = await fetch(`http://127.0.0.1:${port}/`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /data-ordito-explorer/);

  const adapter = await fetch(`http://127.0.0.1:${port}/ordito-core.js`);
  assert.equal(adapter.status, 200);
  assert.match(await adapter.text(), /\/_core\/index\.js/);
});
