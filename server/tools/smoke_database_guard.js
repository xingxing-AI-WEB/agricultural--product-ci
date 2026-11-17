/** Reset-capable MySQL smoke scripts may only target a dedicated `_smoke` database. */
function requireSafeMysqlDatabase(config) {
  const name = String(config && config.mysql && config.mysql.database || '');
  if (!/_smoke/i.test(name)) {
    throw new Error(
      'MySQL smoke refuses database "' + name + '"; DB_NAME must contain "_smoke"'
    );
  }
  return name;
}

module.exports = { requireSafeMysqlDatabase };
