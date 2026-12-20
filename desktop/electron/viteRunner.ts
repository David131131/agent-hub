// Fixed child entry point. Project plugins run only in this process after native consent.
// Use only the selected project's Vite entry point, without npm lifecycle hooks or a shell.
export const viteRunner = String.raw`
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const [, , , host, , number] = process.argv;
const port = Number(number);
const root = process.cwd();
if (host !== '127.0.0.1' || !Number.isInteger(port) || port < 49152 || port > 65535) process.exit(1);
process.on('disconnect', () => process.exit(0));
const { createServer } = await import(pathToFileURL(resolve(root, 'node_modules/vite/dist/node/index.js')).href);
const isolation = {
  name: 'agent-hub-loopback',
  enforce: 'post',
  configResolved(config) {
    const server = config.server;
    if (resolve(config.root) !== root || server.middlewareMode || server.https || server.proxy ||
        !config.base.startsWith('/') || config.base.startsWith('//')) {
      throw Error('此预览不支持代理、HTTPS、外部地址或替换根目录。');
    }
    Object.assign(server, {
      host, port, strictPort: true, open: false, cors: false, allowedHosts: [],
      hmr: { host, port, clientPort: port, protocol: 'ws' },
    });
    server.fs.strict = true;
    server.fs.allow = [config.root];
  },
};
const server = await createServer({
  root, envFile: false, envDir: false, clearScreen: false, plugins: [isolation],
  server: { host, port, strictPort: true, open: false, cors: false, fs: { strict: true, allow: [root] } },
});
await server.listen(port);
const address = server.httpServer?.address();
if (address?.address !== host || address.port !== port) {
  await server.close();
  throw Error('开发服务未在指定的本地端口启动。');
}
process.send({ ready: true, base: server.config.base });
`;
