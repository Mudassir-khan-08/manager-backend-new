require('dotenv').config();
const mysql = require('mysql2/promise');
const bcrypt = require('bcrypt');

async function addAdminUser(username, plainPassword) {
  const connection = await mysql.createConnection({
    host: process.env.DB_HOST,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
  });

  const hashedPassword = await bcrypt.hash(plainPassword, 10);

  await connection.execute(
    'INSERT INTO admins (username, password) VALUES (?, ?)',
    [username, hashedPassword]
  );

  console.log(`Admin user "${username}" added.`);

  await connection.end();
}

// Run for two admins
(async () => {
  try {
    await addAdminUser('admin1', 'password1');
    await addAdminUser('admin2', 'password2');
    process.exit(0);
  } catch (err) {
    console.error(err);
    process.exit(1);
  }
})();
