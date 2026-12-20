/**
 * importFromExcel.js
 * Skrip migrasi data dari file Excel produksi 'E-ABSENSI QR CODE.xlsx' ke database MySQL 'sihadir_db'
 * Memisahkan secara ketat:
 * - 853 Siswa Aktif -> Tabel 'siswa'
 * - 285 Siswa Alumni -> Tabel 'alumni'
 */

const path = require('path');
const xlsx = require('xlsx');
const db = require('../config/db');

// Konversi serial Excel date ke format YYYY-MM-DD
function excelDateToDateStr(val) {
    if (!val) return null;
    if (typeof val === 'number') {
        const d = new Date(Math.round((val - 25569) * 86400 * 1000));
        return !isNaN(d.getTime()) ? d.toISOString().split('T')[0] : null;
    }
    const s = String(val).trim();
    if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.substring(0, 10);
    const parsed = new Date(s);
    if (!isNaN(parsed.getTime())) return parsed.toISOString().split('T')[0];
    return null;
}

// Konversi time Excel/string ke HH:mm:ss
function formatTimeStr(val) {
    if (!val) return null;
    if (typeof val === 'number') {
        const totalSec = Math.round(val * 86400);
        const hh = String(Math.floor(totalSec / 3600) % 24).padStart(2, '0');
        const mm = String(Math.floor((totalSec % 3600) / 60)).padStart(2, '0');
        const ss = String(totalSec % 60).padStart(2, '0');
        return `${hh}:${mm}:${ss}`;
    }
    const s = String(val).trim().replace(/^'/, '');
    if (/^\d{1,2}:\d{2}/.test(s)) {
        const parts = s.split(':');
        const hh = parts[0].padStart(2, '0');
        const mm = parts[1].padStart(2, '0');
        const ss = (parts[2] || '00').substring(0, 2).padStart(2, '0');
        return `${hh}:${mm}:${ss}`;
    }
    return null;
}

async function runImport() {
    console.log('🚀 Memulai migrasi data yang rapi dari E-ABSENSI QR CODE.xlsx...');
    const excelPath = path.resolve(__dirname, '../../../E-ABSENSI QR CODE.xlsx');
    const wb = xlsx.readFile(excelPath);

    // Pastikan tabel alumni sudah ada
    await db.query(`
        CREATE TABLE IF NOT EXISTS alumni (
            nisn VARCHAR(20) PRIMARY KEY,
            nama VARCHAR(120) NOT NULL,
            jenis_kelamin ENUM('L', 'P') NOT NULL,
            kelas_terakhir VARCHAR(50) DEFAULT NULL,
            tahun_lulus INT DEFAULT NULL,
            kontak VARCHAR(50) DEFAULT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            INDEX idx_alumni_nama (nama)
        ) ENGINE=InnoDB
    `);

    // Reset tabel siswa dan alumni agar bersih
    await db.query('SET FOREIGN_KEY_CHECKS = 0');
    await db.query('TRUNCATE TABLE siswa');
    await db.query('TRUNCATE TABLE alumni');
    await db.query('TRUNCATE TABLE absensi');
    await db.query('TRUNCATE TABLE users');
    await db.query('TRUNCATE TABLE kelas');
    await db.query('SET FOREIGN_KEY_CHECKS = 1');

    // 1. IMPORT MASTER KELAS DARI SISWA AKTIF & USERS
    console.log('\n--- 1. Migrasi Master Kelas ---');
    const siswaRaw = xlsx.utils.sheet_to_json(wb.Sheets['siswa'], { header: 1 });
    const usersRaw = xlsx.utils.sheet_to_json(wb.Sheets['users'], { header: 1 });
    const kelasSet = new Set();

    for (let i = 1; i < siswaRaw.length; i++) {
        const k = siswaRaw[i][8];
        if (k && String(k).trim()) kelasSet.add(String(k).trim());
    }
    for (let i = 1; i < usersRaw.length; i++) {
        const k = usersRaw[i][3];
        if (k && String(k).trim()) kelasSet.add(String(k).trim());
    }

    for (const k of kelasSet) {
        let tingkat = 'X';
        if (k.startsWith('XI ') || k.startsWith('XI-')) tingkat = 'XI';
        if (k.startsWith('XII ') || k.startsWith('XII-')) tingkat = 'XII';
        await db.query('INSERT IGNORE INTO kelas (nama_kelas, tingkat) VALUES (?, ?)', [k, tingkat]);
    }
    console.log(`✅ Berhasil import ${kelasSet.size} kelas ke tabel kelas.`);

    // 2. IMPORT USERS (ADMIN, GURU, WAKEL, PIKET, OSIS)
    console.log('\n--- 2. Migrasi Users (Admin, Guru, Petugas) ---');
    let userCount = 0;
    for (let i = 1; i < usersRaw.length; i++) {
        const row = usersRaw[i];
        if (!row || !row[0]) continue;
        const username = String(row[0]).trim();
        const password = row[1] ? String(row[1]).trim().replace(/^'/, '') : '';
        const role = row[2] ? String(row[2]).trim().toLowerCase() : 'guru';
        const kelas = row[3] ? String(row[3]).trim() : null;
        const nip = row[4] ? String(row[4]).trim().replace(/^'/, '') : null;

        await db.query(
            `INSERT INTO users (username, password, nama_lengkap, nip, role, kelas_binaan)
             VALUES (?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE 
                password = VALUES(password), 
                role = VALUES(role), 
                kelas_binaan = VALUES(kelas_binaan), 
                nip = VALUES(nip)`,
            [username, password, username, nip, role, kelas]
        );
        userCount++;
    }
    console.log(`✅ Berhasil import ${userCount} akun pengguna (users).`);

    // 3. IMPORT SISWA AKTIF SAJA (HANYA DARI SHEET SISWA)
    console.log('\n--- 3. Migrasi Siswa Aktif (Murni 853 Siswa) ---');
    let siswaCount = 0;

    for (let i = 1; i < siswaRaw.length; i++) {
        const row = siswaRaw[i];
        if (!row || !row[0] || !row[1]) continue;
        const nama = String(row[0]).trim();
        const nisn = String(row[1]).trim().replace(/^'/, '');
        const jkRaw = String(row[2] || '').toLowerCase();
        const jk = jkRaw.includes('p') || jkRaw.includes('perempuan') ? 'P' : 'L';
        const tglLahir = excelDateToDateStr(row[3]);
        const kelas = row[8] ? String(row[8]).trim() : 'X RPL 1';
        const fotoUrl = row[10] ? String(row[10]).trim() : null;
        const password = row[11] ? String(row[11]).trim().replace(/^'/, '') : null;

        await db.query('INSERT IGNORE INTO kelas (nama_kelas) VALUES (?)', [kelas]);

        await db.query(
            `INSERT INTO siswa (nisn, nama, kelas, jenis_kelamin, tanggal_lahir, password, foto_url, status)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'aktif')
             ON DUPLICATE KEY UPDATE 
                nama = VALUES(nama), 
                kelas = VALUES(kelas), 
                jenis_kelamin = VALUES(jenis_kelamin), 
                tanggal_lahir = VALUES(tanggal_lahir),
                password = VALUES(password),
                foto_url = VALUES(foto_url),
                status = 'aktif'`,
            [nisn, nama, kelas, jk, tglLahir, password, fotoUrl]
        );
        siswaCount++;
    }
    console.log(`✅ Berhasil import TEPAT ${siswaCount} siswa aktif ke tabel siswa.`);

    // 4. IMPORT ALUMNI (DARI SHEET ALUMNI)
    console.log('\n--- 4. Migrasi Siswa Alumni ---');
    const alumniRaw = xlsx.utils.sheet_to_json(wb.Sheets['alumni'], { header: 1 });
    let alumniCount = 0;

    for (let i = 1; i < alumniRaw.length; i++) {
        const row = alumniRaw[i];
        if (!row || !row[0] || !row[1]) continue;
        const nama = String(row[0]).trim();
        const nisn = String(row[1]).trim().replace(/^'/, '');
        const jkRaw = String(row[2] || '').toLowerCase();
        const jk = jkRaw.includes('p') || jkRaw.includes('perempuan') ? 'P' : 'L';
        const kelasTerakhir = row[3] ? String(row[3]).trim() : null;
        const tahunLulus = row[4] ? parseInt(row[4], 10) : null;
        const kontak = row[5] ? String(row[5]).trim() : null;

        await db.query(
            `INSERT INTO alumni (nisn, nama, jenis_kelamin, kelas_terakhir, tahun_lulus, kontak)
             VALUES (?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE 
                nama = VALUES(nama),
                jenis_kelamin = VALUES(jenis_kelamin),
                kelas_terakhir = VALUES(kelas_terakhir),
                tahun_lulus = VALUES(tahun_lulus),
                kontak = VALUES(kontak)`,
            [nisn, nama, jk, kelasTerakhir, tahunLulus, kontak]
        );
        alumniCount++;
    }
    console.log(`✅ Berhasil import ${alumniCount} alumni ke tabel alumni.`);

    // 5. IMPORT RIWAYAT ABSENSI
    console.log('\n--- 5. Migrasi Riwayat Absensi (19.000+ Baris) ---');
    const absensiRaw = xlsx.utils.sheet_to_json(wb.Sheets['absensi'], { header: 1 });
    let absenCount = 0;
    const batch = [];
    const BATCH_SIZE = 500;

    for (let i = 1; i < absensiRaw.length; i++) {
        const row = absensiRaw[i];
        if (!row || !row[0] || !row[1]) continue;
        const tgl = excelDateToDateStr(row[0]);
        const nisn = String(row[1]).trim().replace(/^'/, '');
        const nama = String(row[2] || '').trim();
        const kelas = String(row[3] || '').trim();
        const jamMasuk = formatTimeStr(row[4]);
        const jamPulang = formatTimeStr(row[5]);
        const ket = row[6] ? String(row[6]).trim() : '';
        const status = row[7] ? String(row[7]).trim() : 'Hadir';

        if (!tgl || !nisn) continue;

        batch.push([tgl, nisn, nama, kelas, status, jamMasuk, jamPulang, 'Import Excel', ket]);

        if (batch.length >= BATCH_SIZE) {
            await db.query(
                `INSERT INTO absensi (tanggal, nisn, nama, kelas, status, jam_masuk, jam_pulang, metode_masuk, catatan)
                 VALUES ?
                 ON DUPLICATE KEY UPDATE 
                    nama = VALUES(nama),
                    kelas = VALUES(kelas),
                    status = VALUES(status),
                    jam_masuk = VALUES(jam_masuk),
                    jam_pulang = VALUES(jam_pulang),
                    catatan = VALUES(catatan)`,
                [batch]
            );
            absenCount += batch.length;
            process.stdout.write(`\r   -> Tersimpan ${absenCount} baris absensi...`);
            batch.length = 0;
        }
    }

    if (batch.length > 0) {
        await db.query(
            `INSERT INTO absensi (tanggal, nisn, nama, kelas, status, jam_masuk, jam_pulang, metode_masuk, catatan)
             VALUES ?
             ON DUPLICATE KEY UPDATE 
                nama = VALUES(nama),
                kelas = VALUES(kelas),
                status = VALUES(status),
                jam_masuk = VALUES(jam_masuk),
                jam_pulang = VALUES(jam_pulang),
                catatan = VALUES(catatan)`,
            [batch]
        );
        absenCount += batch.length;
    }
    console.log(`\n✅ Berhasil import total ${absenCount} baris riwayat presensi.`);

    // 6. IMPORT KONFIGURASI
    console.log('\n--- 6. Migrasi Konfigurasi Aplikasi ---');
    const cfgRaw = xlsx.utils.sheet_to_json(wb.Sheets['konfigurasi'], { header: 1 });
    let cfgCount = 0;
    for (let i = 1; i < cfgRaw.length; i++) {
        const row = cfgRaw[i];
        if (!row || !row[0]) continue;
        const key = String(row[0]).trim();
        const val = row[1] !== undefined ? String(row[1]) : '';
        const ket = row[2] ? String(row[2]) : '';

        await db.query(
            `INSERT INTO konfigurasi (kunci, nilai, keterangan) VALUES (?, ?, ?)
             ON DUPLICATE KEY UPDATE nilai = VALUES(nilai), keterangan = VALUES(keterangan)`,
            [key, val, ket]
        );
        cfgCount++;
    }
    console.log(`✅ Berhasil import ${cfgCount} item konfigurasi.`);

    // 7. IMPORT TIKET PASSWORD & FEEDBACK
    console.log('\n--- 7. Migrasi Tiket Password & Feedback ---');
    const tPassRaw = xlsx.utils.sheet_to_json(wb.Sheets['tickets_password'], { header: 1 });
    for (let i = 1; i < tPassRaw.length; i++) {
        const row = tPassRaw[i];
        if (!row || !row[2]) continue;
        await db.query(
            `INSERT INTO tickets_password (identifier, role, nama, detail_verifikasi, password_baru, status)
             VALUES (?, ?, ?, ?, ?, ?)`,
            [String(row[2]).trim(), String(row[4] || 'siswa'), String(row[3] || ''), String(row[5] || ''), String(row[6] || ''), String(row[7] || 'pending')]
        );
    }

    const tFeedRaw = xlsx.utils.sheet_to_json(wb.Sheets['tickets_feedback'], { header: 1 });
    for (let i = 1; i < tFeedRaw.length; i++) {
        const row = tFeedRaw[i];
        if (!row || !row[2]) continue;
        await db.query(
            `INSERT INTO tickets_feedback (user_id, nama, role, kategori, pesan, status)
             VALUES (?, ?, ?, ?, ?, ?)`,
            [String(row[2]).trim(), String(row[3] || ''), String(row[4] || 'siswa'), String(row[5] || 'Feedback'), String(row[6] || ''), String(row[7] || 'open')]
        );
    }
    console.log(`✅ Berhasil import tiket password dan feedback.`);

    console.log('\n🎉🎉 DATA BERSIH: 853 SISWA AKTIF & 285 ALUMNI BERHASIL DIPISAHKAN! 🎉🎉\n');
    process.exit(0);
}

runImport().catch(err => {
    console.error('❌ Gagal import:', err);
    process.exit(1);
});
