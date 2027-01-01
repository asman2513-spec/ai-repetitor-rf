import http from "node:http";
import { duplexPair, Readable } from "node:stream";
// Use the Node HTTP parser and the application's actual request handlers without opening ports.
export function requestInMemory(server, url, options = {}) {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const req = http.request({
      path: target.pathname + target.search,
      method: options.method,
      headers: options.headers,
      signal: options.signal,
      createConnection() {
        const [client, peer] = duplexPair();
        Object.defineProperty(peer, "remoteAddress", { value: "127.0.0.1" });
        client.once("close", () => peer.destroy());
        server.emit("connection", peer);
        return client;
      },
    }, (res) => {
      const body = res.statusCode === 204 ? null : Readable.toWeb(res);
      resolve(new Response(body, { status: res.statusCode, headers: res.headers }));
    });
    req.once("error", reject);
    req.end(options.body);
  });
}
