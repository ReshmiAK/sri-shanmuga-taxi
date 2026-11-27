// pm2 keeps the server running and restarts it if it stops. Start it with:  pm2 start deploy/ecosystem.config.js
// The server reads its settings from backend/.env, so nothing secret lives in this file.
const path = require('path');

module.exports = {
  apps: [
    {
      name: 'shanmuga-taxi-api',
      cwd: path.join(__dirname, '..', 'backend'),
      script: 'src/server.js',
      // Exactly one process: ride offers are tracked in memory, so a second copy would split them.
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      max_memory_restart: '600M',
      kill_timeout: 5000,
      time: true,
      env: { NODE_ENV: 'production' },
    },
  ],
};
