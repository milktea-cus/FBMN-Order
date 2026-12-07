const { spawnSync } = require('node:child_process');
const path = require('node:path');
if (process.env.NODE_ENV === 'production' || !process.env.DATABASE_URL?.startsWith('file:')) {
  console.error('Local migration refused: require explicit local file DATABASE_URL and non-production environment.');
  process.exit(1);
}
const cli = path.resolve('node_modules/prisma/build/index.js');
const result = spawnSync(process.execPath, [cli, 'migrate', 'deploy'], { stdio: 'inherit' });
process.exit(result.status ?? 1);
