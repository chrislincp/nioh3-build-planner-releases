import { run } from '@tauri-apps/cli';

const [command, ...args] = process.argv.slice(2);
const binName = 'npm run tauri';

if (command === 'dev' && !args.includes('--help') && !args.includes('-h')) {
  const { createServer } = await import('vite');
  const server = await createServer({ server: { strictPort: false } });
  try {
    await server.listen();
    server.printUrls();

    // Vite 已经启动，桌面窗口直接使用它实际监听的地址。
    const build = { beforeDevCommand: null, devUrl: server.resolvedUrls.local[0] };
    await run(['dev', '--config', JSON.stringify({ build }), ...args], binName);
  } finally {
    await server.close();
  }
} else {
  await run(process.argv.slice(2), binName);
}
