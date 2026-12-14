const mysql = require('mysql2/promise');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '..', '.env') });

// Konfigurasi Connection Pool MySQL
const pool = mysql.createPool({
    host: process.env.DB_HOST || 'localhost',
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD !== undefined ? process.env.DB_PASSWORD : (process.env.DB_PASS || ''),
    database: process.env.DB_NAME || 'sihadir_db',
    port: parseInt(process.env.DB_PORT || '3306', 10),
    waitForConnections: true,
    connectionLimit: 5,
    maxIdle: 3,
    idleTimeout: 60000,
    queueLimit: 100,
    enableKeepAlive: true,
    keepAliveInitialDelay: 0,
    dateStrings: true
});

// Helper untuk uji koneksi awal
async function testConnection() {
    try {
        const connection = await pool.getConnection();
        console.log('✅ [Database] Berhasil terhubung ke database MySQL:', process.env.DB_NAME || 'sihadir_db');
        connection.release();
        return true;
    } catch (err) {
        console.error('❌ [Database Error] Gagal koneksi ke MySQL:', err.message);
        return false;
    }
}

module.exports = {
    pool,
    query: (sql, params) => pool.query(sql, params),
    execute: (sql, params) => pool.execute(sql, params),
    testConnection
};
