/**
 * Production release gate for secrets that must never be accepted in a
 * deployed runtime. This runs before code replacement/restart.
 */
if (!process.env.NODE_ENV) process.env.NODE_ENV = 'production';
require('../src/config');

const failures = [];
if (String(process.env.NODE_ENV || '').toLowerCase() === 'production') {
  if (String(process.env.XZ_MFA_DEMO_CODE || '').trim()) {
    failures.push('XZ_MFA_DEMO_CODE must be empty in production');
  }
}

if (failures.length) {
  console.error('[production-preflight] FAIL');
  failures.forEach(function (message) { console.error('- ' + message); });
  process.exit(1);
}

console.log('[production-preflight] PASS');
