const db = require('../config/db');
const { getTodayString, getNowTimeString, normalizeDateStr } = require('../utils/dateHelper');
const { calculateDistance } = require('../utils/geoHelper');
const path = require('path');
const fs = require('fs');
const xlsx = require('xlsx');

// Direktori buffer fisik di disk untuk upload chunked file besar (Aman untuk multi-process Passenger)
const CHUNK_TEMP_DIR = path.join(__dirname, '..', '..', 'temp', 'chunks');
try {
    if (!fs.existsSync(CHUNK_TEMP_DIR)) fs.mkdirSync(CHUNK_TEMP_DIR, { recursive: true, mode: 0o755 });
} catch (_) {}

const absensiController = {
    /**
     * Konfigurasi Lokasi Sekolah & Jam Masuk
     */
    async getSchoolLocationConfig() {
        try {
            const [rows] = await db.query('SELECT * FROM konfigurasi');
            const map = {};
            rows.forEach(r => { map[r.kunci] = r.nilai; });

            return {
                latitude: parseFloat(map['school_lat'] || '-6.300000'),
                longitude: parseFloat(map['school_lng'] || '106.800000'),
                radiusMeter: parseInt(map['school_radius_meter'] || '150', 10),
                geofencingEnabled: true,
                biometricFaceMandiri: map['biometric_face_mandiri'] !== undefined ? (String(map['biometric_face_mandiri']).toLowerCase() === 'true' || map['biometric_face_mandiri'] === '1') : true,
                schoolName: map['school_name'] || 'SIHADIR',
                schoolSubbrand: map['school_subbrand'] || 'by SIHADIR',
                schoolLogo: map['school_logo'] || '/assets/logo-sihadir.png'
            };
        } catch (err) {
            return {
                latitude: -6.300000,
                longitude: 106.800000,
                radiusMeter: 150,
                geofencingEnabled: true,
                biometricFaceMandiri: true,
                schoolName: 'SIHADIR',
                schoolSubbrand: 'by SIHADIR',
                schoolLogo: '/assets/logo-sihadir.png'
            };
        }
    },

    /**
     * Ambil Batas Jam Masuk (Batas Late) Hari Ini dari Jadwal Harian
     */
    async getBatasLateHariIni() {
        try {
            const [cfgRows] = await db.query("SELECT kunci, nilai FROM konfigurasi WHERE kunci IN ('jadwal_harian', 'jam_masuk_normal')");
            const cfg = {};
            cfgRows.forEach(r => { cfg[r.kunci] = r.nilai; });

            let batasLate = '06:45:00';
            if (cfg['jam_masuk_normal']) {
                batasLate = String(cfg['jam_masuk_normal']).trim();
            }

            if (cfg['jadwal_harian']) {
                try {
                    const jh = JSON.parse(cfg['jadwal_harian']);
                    const nowWib = new Date(new Date().toLocaleString("en-US", { timeZone: "Asia/Jakarta" }));
                    const jsDay = nowWib.getDay(); // 0 = Sun, 1 = Mon, ..., 6 = Sat
                    const key = jsDay === 0 ? '7' : String(jsDay);
                    if (jh[key] && jh[key].masuk_akhir) {
                        batasLate = String(jh[key].masuk_akhir).trim();
                    }
                } catch (e) {}
            }

            if (batasLate.length === 5) batasLate += ':00';
            return batasLate;
        } catch (e) {
            return '06:45:00';
        }
    },

    /**
     * Scan Absensi Cepat oleh Petugas OSIS / Guru Piket
     */
    async scanAbsensi(nisn, scannerRole, scannerKelas, scannerUser) {
        try {
            if (!nisn) return { success: false, message: 'NISN tidak boleh kosong.' };
            const cleanNisn = String(nisn).trim();

            // 1. Cari data siswa (dukung fleksibilitas leading zero pada barcode/kartu)
            const [siswaRows] = await db.query(
                'SELECT * FROM siswa WHERE nisn = ? OR TRIM(LEADING "0" FROM nisn) = TRIM(LEADING "0" FROM ?) LIMIT 1',
                [cleanNisn, cleanNisn]
            );
            if (siswaRows.length === 0) {
                return { success: false, message: `Siswa dengan NISN ${cleanNisn} tidak ditemukan.` };
            }

            const siswa = siswaRows[0];
            const actualNisn = siswa.nisn;
            const today = getTodayString();
            const nowTime = getNowTimeString();

            // 2. Ambil batas jam masuk
            const [cfgRows] = await db.query("SELECT * FROM konfigurasi WHERE kunci IN ('toleransi_terlambat', 'mode_absen_aktif')");
            const cfg = {};
            cfgRows.forEach(r => { cfg[r.kunci] = r.nilai; });

            const modeAbsen = cfg['mode_absen_aktif'] || 'masuk';
            const jamNormal = await this.getBatasLateHariIni();

            // Cek apakah sudah ada rekaman presensi hari ini
            const [absenRows] = await db.query(
                'SELECT * FROM absensi WHERE tanggal = ? AND (nisn = ? OR TRIM(LEADING "0" FROM nisn) = TRIM(LEADING "0" FROM ?)) LIMIT 1',
                [today, actualNisn, actualNisn]
            );

            const inputLabel = scannerUser || (scannerRole === 'osis' ? 'OSIS' : (scannerRole === 'piket' ? 'Piket' : 'Petugas'));

            if (modeAbsen === 'pulang') {
                if (absenRows.length === 0) {
                    // Belum absen masuk, langsung catat pulang
                    const catatanPulang = `Pulang (Input: ${inputLabel})`;
                    await db.query(
                        `INSERT INTO absensi (tanggal, nisn, nama, kelas, status, jam_pulang, metode_masuk, petugas_pulang, catatan)
                         VALUES (?, ?, ?, ?, 'Hadir', ?, 'Scan QR Pulang', ?, ?)`,
                        [today, actualNisn, siswa.nama, siswa.kelas, nowTime, inputLabel, catatanPulang]
                    );
                } else {
                    // Cegah scan pulang ganda jika sudah pernah tercatat pulang
                    if (absenRows[0].jam_pulang) {
                        return {
                            success: false,
                            already: true,
                            nama: siswa.nama,
                            kelas: siswa.kelas,
                            message: `${siswa.nama} sudah melakukan presensi pulang hari ini pada ${absenRows[0].jam_pulang}.`,
                            data: { nisn: actualNisn, nama: siswa.nama, kelas: siswa.kelas, status: 'Pulang', jam: absenRows[0].jam_pulang }
                        };
                    }
                    let ketSaatIni = absenRows[0].catatan || '';
                    let ketBaru = ketSaatIni ? `${ketSaatIni} & Pulang (Input: ${inputLabel})` : `Pulang (Input: ${inputLabel})`;
                    await db.query(
                        `UPDATE absensi SET jam_pulang = ?, petugas_pulang = ?, catatan = ? WHERE id = ?`,
                        [nowTime, inputLabel, ketBaru, absenRows[0].id]
                    );
                }
                return {
                    success: true,
                    type: 'pulang',
                    nama: siswa.nama,
                    kelas: siswa.kelas,
                    jamPulang: nowTime,
                    jam: nowTime,
                    message: `Presensi Pulang tercatat: ${siswa.nama} (${siswa.kelas}) pukul ${nowTime}`,
                    data: { nisn: actualNisn, nama: siswa.nama, kelas: siswa.kelas, status: 'Pulang', jam: nowTime }
                };
            }

            // Mode Masuk
            if (absenRows.length > 0) {
                return {
                    success: false,
                    already: true,
                    nama: siswa.nama,
                    kelas: siswa.kelas,
                    message: `${siswa.nama} sudah melakukan presensi masuk hari ini pada ${absenRows[0].jam_masuk || '-'}.`,
                    data: { nisn: actualNisn, nama: siswa.nama, kelas: siswa.kelas, status: absenRows[0].status, jam: absenRows[0].jam_masuk }
                };
            }

            // Tentukan status Masuk & Catatan
            const isLate = nowTime > jamNormal;
            const status = 'Hadir';
            const catatan = isLate ? `Terlambat (Input: ${inputLabel})` : `Tepat Waktu (Input: ${inputLabel})`;

            await db.query(
                `INSERT INTO absensi (tanggal, nisn, nama, kelas, status, jam_masuk, metode_masuk, petugas_masuk, catatan)
                 VALUES (?, ?, ?, ?, ?, ?, 'Scan QR', ?, ?)`,
                [today, actualNisn, siswa.nama, siswa.kelas, status, nowTime, inputLabel, catatan]
            );

            return {
                success: true,
                type: 'datang',
                nama: siswa.nama,
                kelas: siswa.kelas,
                jamDatang: nowTime,
                jam: nowTime,
                status: status,
                keterangan: catatan,
                fotoUrl: siswa.foto_url || '',
                message: `Presensi Berhasil: ${siswa.nama} (${siswa.kelas}) - ${status} (${nowTime})${isLate ? ' - Terlambat' : ''}`,
                data: {
                    nisn: actualNisn,
                    nama: siswa.nama,
                    kelas: siswa.kelas,
                    status: status,
                    keterangan: catatan,
                    jam: nowTime,
                    fotoUrl: siswa.foto_url || ''
                }
            };
        } catch (err) {
            // Tangani race condition jika request paralel mencoba INSERT di milidetik yang sama
            if (err && (err.code === 'ER_DUP_ENTRY' || err.errno === 1062)) {
                return {
                    success: false,
                    already: true,
                    nama: siswa ? siswa.nama : '',
                    kelas: siswa ? siswa.kelas : '',
                    message: `${siswa ? siswa.nama : 'Siswa'} sudah tercatat presensi hari ini.`,
                    data: { nisn: actualNisn, nama: siswa ? siswa.nama : '', status: 'Hadir' }
                };
            }
            console.error('scanAbsensi error:', err);
            return { success: false, message: 'Gagal mencatat absensi: ' + err.message };
        }
    },

    /**
     * Batch Scan Absensi (Menerima antrian scan sekaligus)
     */
    async batchScanAbsensi(nisnList, scannerRole, scannerKelas, scannerUser) {
        if (!Array.isArray(nisnList) || nisnList.length === 0) {
            return { success: false, message: 'Daftar NISN kosong.' };
        }

        const results = [];
        for (const nisn of nisnList) {
            const res = await absensiController.scanAbsensi(nisn, scannerRole, scannerKelas, scannerUser);
            if (res.success) {
                results.push({
                    nisn,
                    nama: res.nama || (res.data && res.data.nama) || nisn,
                    kelas: res.kelas || (res.data && res.data.kelas) || '',
                    success: true,
                    type: res.type || 'datang',
                    jamDatang: res.jamDatang || res.jam,
                    jamPulang: res.jamPulang || res.jam,
                    message: res.message
                });
            } else {
                results.push({
                    nisn,
                    nama: res.nama || (res.data && res.data.nama) || nisn,
                    kelas: res.kelas || (res.data && res.data.kelas) || '',
                    success: false,
                    message: res.message || 'Gagal scan'
                });
            }
        }
        return { success: true, results };
    },

    /**
     * Submit Absen Mandiri (Geofencing GPS Siswa dari Smartphone)
     */
    async submitAbsenMandiri(token, userLat, userLng, accuracy, requestedMode) {
        try {
            if (!token) return { success: false, message: 'Sesi tidak valid. Silakan login kembali.' };

            const [sessRows] = await db.query('SELECT * FROM sessions WHERE token = ? AND role = "siswa" LIMIT 1', [token]);
            if (sessRows.length === 0) return { success: false, message: 'Sesi tidak ditemukan atau kedaluwarsa. Silakan login ulang.' };

            const sess = sessRows[0];
            const cleanNisn = String(sess.user_id || '').trim();

            // Ambil data siswa dari master siswa agar nama & kelas selalu presisi
            const [siswaRows] = await db.query(
                'SELECT * FROM siswa WHERE nisn = ? OR TRIM(LEADING "0" FROM nisn) = TRIM(LEADING "0" FROM ?) LIMIT 1',
                [cleanNisn, cleanNisn]
            );
            const siswa = siswaRows.length > 0 ? siswaRows[0] : { nisn: cleanNisn, nama: sess.nama, kelas: sess.kelas };
            const actualNisn = siswa.nisn;

            // Validasi Geofencing
            const [cfgRows] = await db.query("SELECT * FROM konfigurasi WHERE kunci IN ('school_lat', 'school_lng', 'school_radius_meter', 'school_radius', 'geofence_mandiri', 'jam_masuk_normal')");
            const cfg = {};
            cfgRows.forEach(r => { cfg[r.kunci] = r.nilai; });

            const sLat = parseFloat(cfg['school_lat'] || '-6.284');
            const sLng = parseFloat(cfg['school_lng'] || '106.7938');
            const maxRadius = parseInt(cfg['school_radius'] !== undefined ? cfg['school_radius'] : (cfg['school_radius_meter'] || '150'), 10);
            const isGeofenceMandiri = cfg['geofence_mandiri'] !== undefined 
                ? (String(cfg['geofence_mandiri']).toLowerCase() === 'true' || cfg['geofence_mandiri'] === true || cfg['geofence_mandiri'] === '1' || cfg['geofence_mandiri'] === 1)
                : true;

            const distance = calculateDistance(userLat, userLng, sLat, sLng);
            // Hanya tolak jika saklar Geofence Mandiri AKTIF dan jarak melebihi batas
            if (isGeofenceMandiri && distance > maxRadius) {
                return {
                    success: false,
                    outOfRange: true,
                    distance: distance,
                    maxRadius: maxRadius,
                    message: `Anda berada di luar radius sekolah! Jarak Anda: ${distance} meter (Maksimal: ${maxRadius} meter).`
                };
            }

            const distLabel = (distance !== null && !isNaN(distance)) ? `Mandiri GPS ${Math.round(distance)}m` : 'Mandiri GPS';

            const today = getTodayString();
            const nowTime = getNowTimeString();
            const jamNormal = await this.getBatasLateHariIni();
            const isLate = nowTime > jamNormal;
            const status = 'Hadir';

            const [existRows] = await db.query(
                'SELECT * FROM absensi WHERE tanggal = ? AND (nisn = ? OR TRIM(LEADING "0" FROM nisn) = TRIM(LEADING "0" FROM ?)) LIMIT 1',
                [today, actualNisn, actualNisn]
            );

            if (existRows.length > 0) {
                if (requestedMode === 'pulang') {
                    if (existRows[0].jam_pulang) {
                        return { success: false, message: `Anda sudah melakukan Absen Pulang hari ini pada pukul ${String(existRows[0].jam_pulang).substring(0, 5)}.` };
                    }
                    let ketSaatIni = existRows[0].catatan || '';
                    let ketBaru = ketSaatIni ? `${ketSaatIni} & Pulang (Input: ${distLabel})` : `Pulang (Input: ${distLabel})`;
                    await db.query('UPDATE absensi SET jam_pulang = ?, petugas_pulang = ?, catatan = ? WHERE id = ?', [nowTime, distLabel, ketBaru, existRows[0].id]);
                    return {
                        success: true,
                        message: `Absen Pulang berhasil dicatat pada ${nowTime}.`,
                        type: 'pulang',
                        jamPulang: nowTime,
                        nama: siswa.nama,
                        kelas: siswa.kelas,
                        status: existRows[0].status || 'Hadir',
                        nextStep: 'Presensi hari ini telah lengkap.'
                    };
                }
                return {
                    success: false,
                    message: `Anda sudah melakukan Absen Masuk hari ini pada pukul ${String(existRows[0].jam_masuk || '-').substring(0, 5)}. Silakan pilih mode Absen Pulang.`
                };
            }

            if (requestedMode === 'pulang') {
                // Belum absen masuk, langsung catat pulang
                const catatanPulang = `Pulang (Input: ${distLabel})`;
                await db.query(
                    `INSERT INTO absensi (tanggal, nisn, nama, kelas, status, jam_pulang, metode_masuk, petugas_pulang, latitude, longitude, catatan)
                     VALUES (?, ?, ?, ?, 'Hadir', ?, 'Mandiri GPS', ?, ?, ?, ?)`,
                    [today, actualNisn, siswa.nama, siswa.kelas, nowTime, distLabel, userLat, userLng, catatanPulang]
                );
                return {
                    success: true,
                    message: `Absen Pulang berhasil dicatat pada ${nowTime}.`,
                    type: 'pulang',
                    jamPulang: nowTime,
                    nama: siswa.nama,
                    kelas: siswa.kelas,
                    status: 'Hadir',
                    nextStep: 'Presensi hari ini telah lengkap.'
                };
            }

            const catatan = isLate ? `Terlambat (Input: ${distLabel})` : `Tepat Waktu (Input: ${distLabel})`;
            await db.query(
                `INSERT INTO absensi (tanggal, nisn, nama, kelas, status, jam_masuk, metode_masuk, petugas_masuk, latitude, longitude, catatan)
                 VALUES (?, ?, ?, ?, ?, ?, 'Mandiri GPS', ?, ?, ?, ?)`,
                [today, actualNisn, siswa.nama, siswa.kelas, status, nowTime, distLabel, userLat, userLng, catatan]
            );

            return {
                success: true,
                message: `Presensi Mandiri Berhasil! Status: Hadir ${isLate ? '(Terlambat)' : '(Tepat Waktu)'} (${nowTime})`,
                type: 'masuk',
                jamDatang: nowTime,
                nama: siswa.nama,
                kelas: siswa.kelas,
                status: status,
                nextStep: 'Lakukan absen pulang saat jam pulang dibuka.'
            };
        } catch (err) {
            if (err && (err.code === 'ER_DUP_ENTRY' || err.errno === 1062)) {
                return {
                    success: false,
                    already: true,
                    message: 'Presensi Anda sudah tercatat hari ini.'
                };
            }
            console.error('submitAbsenMandiri error:', err);
            return { success: false, message: 'Gagal submit absen mandiri: ' + err.message };
        }
    },

    /**
     * Ambil Status Absen Siswa Hari Ini (untuk widget Absen Mandiri)
     */
    async getStudentTodayStatus(token) {
        try {
            if (!token) return { success: false, message: 'Token tidak valid' };
            const [sess] = await db.query('SELECT * FROM sessions WHERE token = ? LIMIT 1', [token]);
            if (sess.length === 0) return { success: false, message: 'Sesi berakhir' };

            const cleanNisn = String(sess[0].user_id || '').trim();
            const today = getTodayString();
            const [rows] = await db.query(
                `SELECT * FROM absensi 
                 WHERE tanggal = ? AND (nisn = ? OR TRIM(LEADING '0' FROM nisn) = TRIM(LEADING '0' FROM ?)) 
                 LIMIT 1`,
                [today, cleanNisn, cleanNisn]
            );

            if (rows.length === 0) {
                return {
                    success: true,
                    data: {
                        nisn: cleanNisn,
                        hasAbsen: false,
                        hasMasuk: false,
                        jamMasuk: null,
                        hasPulang: false,
                        jamPulang: null,
                        status: null,
                        suggestedMode: 'masuk'
                    }
                };
            }

            const r = rows[0];
            const hasMasuk = !!r.jam_masuk;
            const jamMasuk = r.jam_masuk ? String(r.jam_masuk).substring(0, 5) : null;
            const hasPulang = !!r.jam_pulang;
            const jamPulang = r.jam_pulang ? String(r.jam_pulang).substring(0, 5) : null;
            const suggestedMode = !hasMasuk ? 'masuk' : (!hasPulang ? 'pulang' : 'selesai');

            return {
                success: true,
                data: {
                    nisn: cleanNisn,
                    hasAbsen: true,
                    hasMasuk,
                    jamMasuk,
                    hasPulang,
                    jamPulang,
                    status: r.status,
                    metode: r.metode_masuk,
                    suggestedMode
                }
            };
        } catch (err) {
            return { success: false, message: err.message };
        }
    },

    /**
     * Ambil Data Absensi Hari Ini untuk Dashboard Siswa
     */
    async getAbsensiToday(nisn) {
        try {
            if (!nisn) return { success: false, message: 'NISN tidak valid' };
            const cleanNisn = String(nisn || '').trim();
            const today = getTodayString();

            // 1. Ambil Rekaman Absensi Siswa Hari Ini DULUAN
            const [rows] = await db.query(
                `SELECT * FROM absensi 
                 WHERE tanggal = ? AND (nisn = ? OR TRIM(LEADING '0' FROM nisn) = TRIM(LEADING '0' FROM ?)) 
                 LIMIT 1`,
                [today, cleanNisn, cleanNisn]
            );

            // JIKA SISWA SUDAH MEMILIKI DATA ABSENSI HARI INI:
            // JANGAN pernah anggap libur! Tampilkan jam kehadiran siswa di dashboard.
            if (rows.length > 0) {
                const r = rows[0];
                return {
                    success: true,
                    data: {
                        tanggal: r.tanggal,
                        jamDatang: r.jam_masuk ? String(r.jam_masuk).substring(0, 5) : '',
                        jamPulang: r.jam_pulang ? String(r.jam_pulang).substring(0, 5) : '',
                        status: r.status,
                        metode: r.metode_masuk,
                        catatan: r.catatan
                    },
                    isLibur: false,
                    keteranganLibur: ''
                };
            }

            // 2. JIKA BELUM ADA DATA ABSENSI HARI INI, barulah cek status libur
            // A. Cek Tabel hari_libur (Tanggal Merah Khusus)
            const [liburRows] = await db.query('SELECT * FROM hari_libur WHERE tanggal = ? LIMIT 1', [today]);
            let isLibur = false;
            let keteranganLibur = '';

            if (liburRows.length > 0) {
                isLibur = true;
                keteranganLibur = liburRows[0].keterangan || 'Hari Libur';
            } else {
                // B. Cek Konfigurasi jadwal_harian
                const [cfgRows] = await db.query("SELECT nilai FROM konfigurasi WHERE kunci = 'jadwal_harian' LIMIT 1");
                const nowWib = new Date(new Date().toLocaleString("en-US", { timeZone: "Asia/Jakarta" }));
                const jsDay = nowWib.getDay(); // 0 = Minggu, 1 = Senin, ...
                const key = jsDay === 0 ? '7' : String(jsDay);
                const dayNames = { '1': 'Senin', '2': 'Selasa', '3': 'Rabu', '4': 'Kamis', '5': 'Jumat', '6': 'Sabtu', '7': 'Minggu' };

                if (cfgRows.length > 0 && cfgRows[0].nilai) {
                    try {
                        const jh = JSON.parse(cfgRows[0].nilai);
                        if (jh[key] && (jh[key].libur === true || jh[key].libur === 'true' || jh[key].libur === 1 || jh[key].libur === '1')) {
                            isLibur = true;
                            keteranganLibur = 'Libur Rutin: Hari ' + (dayNames[key] || '');
                        }
                    } catch (_) {}
                }
            }

            return {
                success: true,
                data: null,
                isLibur,
                keteranganLibur
            };
        } catch (err) {
            console.error('getAbsensiToday error:', err);
            return { success: false, message: err.message };
        }
    },

    /**
     * Leaderboard Kecepatan & Kelengkapan Absensi per Wali Kelas
     */
    async getLeaderboardWakel(filterDate, filterEndDate) {
        try {
            const today = getTodayString();
            const startDate = filterDate ? String(filterDate).trim() : today;
            const endDate = filterEndDate ? String(filterEndDate).trim() : startDate;
            const isRange = (startDate !== endDate);

            if (!isRange) {
                // 1. Mode Harian (Single Date)
                const targetDate = startDate;

                // Query siswa yang hadir / terlambat hari ini, urutkan jam kedatangan tercepat
                const [siswaRows] = await db.query(
                    `SELECT nisn, nama, kelas, jam_masuk, status, catatan
                     FROM absensi
                     WHERE tanggal = ? AND (status = 'Hadir' OR status = 'Terlambat')
                     ORDER BY jam_masuk ASC`,
                    [targetDate]
                );

                const topSiswa = siswaRows.map(r => ({
                    nisn: r.nisn,
                    nama: r.nama,
                    kelas: r.kelas,
                    jamMasuk: r.jam_masuk ? String(r.jam_masuk).substring(0, 8) : '07:00:00',
                    status: r.status,
                    keterangan: r.catatan || (r.status === 'Terlambat' ? 'Terlambat' : 'Tepat Waktu')
                }));

                // Query petugas scanner hari ini (gabungan scan masuk dan scan pulang)
                const [officerRows] = await db.query(
                    `SELECT 
                        officer as \`key\`,
                        COUNT(*) as totalScan,
                        MIN(scanTime) as firstScan,
                        MAX(scanTime) as lastScan
                     FROM (
                        SELECT petugas_masuk as officer, jam_masuk as scanTime 
                        FROM absensi 
                        WHERE tanggal = ? AND petugas_masuk IS NOT NULL AND TRIM(petugas_masuk) != ''
                        UNION ALL
                        SELECT petugas_pulang as officer, jam_pulang as scanTime 
                        FROM absensi 
                        WHERE tanggal = ? AND petugas_pulang IS NOT NULL AND TRIM(petugas_pulang) != ''
                     ) as combined_officers
                     GROUP BY officer
                     ORDER BY totalScan DESC`,
                    [targetDate, targetDate]
                );

                // Ambil referensi akun dari tabel users untuk verifikasi role
                let osisUsernames = new Set();
                let nonOsisUsernames = new Set();
                let userFullNames = new Map();
                try {
                    const [userRows] = await db.query(`SELECT username, nama_lengkap, role FROM users`);
                    userRows.forEach(u => {
                        const uName = (u.username || '').toLowerCase().trim();
                        const uFull = (u.nama_lengkap || '').toLowerCase().trim();
                        const r = (u.role || '').toLowerCase().trim();

                        if (uName && u.nama_lengkap) userFullNames.set(uName, u.nama_lengkap);

                        if (r === 'osis' || uName.includes('osis') || uFull.includes('osis')) {
                            if (uName) osisUsernames.add(uName);
                            if (uFull) osisUsernames.add(uFull);
                        } else if (['guru', 'piket', 'admin', 'wakel'].includes(r)) {
                            if (uName) nonOsisUsernames.add(uName);
                            if (uFull) nonOsisUsernames.add(uFull);
                        }
                    });
                } catch (userErr) {
                    console.warn('Gagal load user rows untuk filter leaderboard:', userErr.message);
                }

                // Filter eksklusif: HANYA PETUGAS OSIS (kecualikan guru, piket, admin, mandiri)
                const topPetugas = officerRows
                    .filter(o => {
                        const rawKey = String(o.key || '').trim();
                        const k = rawKey.toLowerCase();
                        
                        // Buang akun mandiri, admin, piket secara eksplisit
                        if (k.includes('mandiri') || k.includes('gps')) return false;
                        if (k.includes('admin') || k.includes('piket')) return false;
                        if (nonOsisUsernames.has(k) && !k.includes('osis')) return false;

                        // Terima jika nama/username mengandung 'osis' atau terdaftar sebagai role 'osis'
                        const isOsisByName = k.includes('osis');
                        const isOsisByRole = osisUsernames.has(k);

                        return isOsisByName || isOsisByRole;
                    })
                    .map(o => {
                        const rawKey = String(o.key || '').trim();
                        const k = rawKey.toLowerCase();
                        const displayName = userFullNames.get(k) || rawKey;
                        return {
                            key: rawKey,
                            nama: displayName,
                            role: 'OSIS',
                            info: 'Petugas Gerbang',
                            totalScan: Number(o.totalScan || 0),
                            firstScan: o.firstScan ? String(o.firstScan).substring(0, 8) : '-',
                            lastScan: o.lastScan ? String(o.lastScan).substring(0, 8) : '-'
                        };
                    });

                return {
                    success: true,
                    tanggal: targetDate,
                    startDate: startDate,
                    endDate: endDate,
                    isRange: false,
                    totalHadir: topSiswa.length,
                    topSiswa: topSiswa.slice(0, 30),
                    topPetugas: topPetugas.slice(0, 20)
                };
            } else {
                // 2. Mode Rentang Waktu (Date Range)
                const [studentRows] = await db.query(
                    `SELECT 
                        nisn, nama, kelas,
                        COUNT(DISTINCT tanggal) as totalHadir,
                        AVG(TIME_TO_SEC(jam_masuk)) as avgSec
                     FROM absensi
                     WHERE tanggal BETWEEN ? AND ? AND (status = 'Hadir' OR status = 'Terlambat')
                     GROUP BY nisn, nama, kelas
                     ORDER BY totalHadir DESC, avgSec ASC
                     LIMIT 50`,
                    [startDate, endDate]
                );

                const topSiswa = studentRows.map(r => {
                    const avgSeconds = Math.round(Number(r.avgSec) || 25200);
                    const h = String(Math.floor(avgSeconds / 3600)).padStart(2, '0');
                    const m = String(Math.floor((avgSeconds % 3600) / 60)).padStart(2, '0');
                    const s = String(Math.floor(avgSeconds % 60)).padStart(2, '0');
                    return {
                        nisn: r.nisn,
                        nama: r.nama,
                        kelas: r.kelas,
                        totalHadir: Number(r.totalHadir),
                        avgSeconds: avgSeconds,
                        jamMasuk: `${h}:${m}:${s}`,
                        status: 'Hadir'
                    };
                });

                // Query petugas scanner periode rentang waktu (gabungan scan masuk dan scan pulang)
                const [officerRows] = await db.query(
                    `SELECT 
                        officer as \`key\`,
                        COUNT(*) as totalScan,
                        COUNT(DISTINCT tanggal) as activeDaysCount
                     FROM (
                        SELECT tanggal, petugas_masuk as officer 
                        FROM absensi 
                        WHERE tanggal BETWEEN ? AND ? AND petugas_masuk IS NOT NULL AND TRIM(petugas_masuk) != ''
                        UNION ALL
                        SELECT tanggal, petugas_pulang as officer 
                        FROM absensi 
                        WHERE tanggal BETWEEN ? AND ? AND petugas_pulang IS NOT NULL AND TRIM(petugas_pulang) != ''
                     ) as combined_officers
                     GROUP BY officer
                     ORDER BY totalScan DESC
                     LIMIT 50`,
                    [startDate, endDate, startDate, endDate]
                );

                let osisUsernames = new Set();
                let nonOsisUsernames = new Set();
                let userFullNames = new Map();
                try {
                    const [userRows] = await db.query(`SELECT username, nama_lengkap, role FROM users`);
                    userRows.forEach(u => {
                        const uName = (u.username || '').toLowerCase().trim();
                        const uFull = (u.nama_lengkap || '').toLowerCase().trim();
                        const r = (u.role || '').toLowerCase().trim();

                        if (uName && u.nama_lengkap) userFullNames.set(uName, u.nama_lengkap);

                        if (r === 'osis' || uName.includes('osis') || uFull.includes('osis')) {
                            if (uName) osisUsernames.add(uName);
                            if (uFull) osisUsernames.add(uFull);
                        } else if (['guru', 'piket', 'admin', 'wakel'].includes(r)) {
                            if (uName) nonOsisUsernames.add(uName);
                            if (uFull) nonOsisUsernames.add(uFull);
                        }
                    });
                } catch (userErr) {
                    console.warn('Gagal load user rows untuk filter leaderboard range:', userErr.message);
                }

                // Filter eksklusif: HANYA PETUGAS OSIS
                const topPetugas = officerRows
                    .filter(o => {
                        const rawKey = String(o.key || '').trim();
                        const k = rawKey.toLowerCase();
                        
                        if (k.includes('mandiri') || k.includes('gps')) return false;
                        if (k.includes('admin') || k.includes('piket')) return false;
                        if (nonOsisUsernames.has(k) && !k.includes('osis')) return false;

                        const isOsisByName = k.includes('osis');
                        const isOsisByRole = osisUsernames.has(k);

                        return isOsisByName || isOsisByRole;
                    })
                    .map(o => {
                        const rawKey = String(o.key || '').trim();
                        const k = rawKey.toLowerCase();
                        const displayName = userFullNames.get(k) || rawKey;
                        const totalScan = Number(o.totalScan || 0);
                        const activeDaysCount = Number(o.activeDaysCount || 1);
                        const avgDailyScan = Math.round(totalScan / (activeDaysCount || 1));
                        return {
                            key: rawKey,
                            nama: displayName,
                            role: 'OSIS',
                            info: 'Petugas Gerbang',
                            totalScan: totalScan,
                            activeDaysCount: activeDaysCount,
                            avgDailyScan: avgDailyScan
                        };
                    });

                return {
                    success: true,
                    tanggal: `${startDate} s.d. ${endDate}`,
                    startDate: startDate,
                    endDate: endDate,
                    isRange: true,
                    totalHadir: topSiswa.length,
                    topSiswa: topSiswa,
                    topPetugas: topPetugas
                };
            }
        } catch (err) {
            console.error('getLeaderboardWakel error:', err);
            return { success: false, message: 'Gagal memuat leaderboard: ' + err.message };
        }
    },

    /**
     * Mode Absensi Getter & Setter
     */
    async getModeAbsen() {
        try {
            const [rows] = await db.query("SELECT nilai FROM konfigurasi WHERE kunci = 'mode_absen_aktif' LIMIT 1");
            return { success: true, mode: rows.length > 0 ? rows[0].nilai : 'masuk' };
        } catch (err) {
            return { success: true, mode: 'masuk' };
        }
    },

    async setModeAbsen(mode) {
        try {
            await db.query("REPLACE INTO konfigurasi (kunci, nilai, keterangan) VALUES ('mode_absen_aktif', ?, 'Mode scan aktif')", [mode]);
            return { success: true, mode };
        } catch (err) {
            return { success: false, message: err.message };
        }
    },

    /**
     * Konfigurasi Lengkap Aplikasi (getAppConfig)
     */
    async getAppConfig() {
        try {
            const defaultJadwal = {
                "1": {"libur":false,"masuk_mulai":"06:00","masuk_akhir":"07:15","masuk_tutup":"07:30","pulang_mulai":"15:00","pulang_akhir":"17:00","tutup_sistem":"18:00"},
                "2": {"libur":false,"masuk_mulai":"06:00","masuk_akhir":"07:15","masuk_tutup":"07:30","pulang_mulai":"15:00","pulang_akhir":"17:00","tutup_sistem":"18:00"},
                "3": {"libur":false,"masuk_mulai":"06:00","masuk_akhir":"07:15","masuk_tutup":"07:30","pulang_mulai":"15:00","pulang_akhir":"17:00","tutup_sistem":"18:00"},
                "4": {"libur":false,"masuk_mulai":"06:00","masuk_akhir":"07:15","masuk_tutup":"07:30","pulang_mulai":"15:00","pulang_akhir":"17:00","tutup_sistem":"18:00"},
                "5": {"libur":false,"masuk_mulai":"06:00","masuk_akhir":"07:15","masuk_tutup":"07:30","pulang_mulai":"15:00","pulang_akhir":"17:00","tutup_sistem":"18:00"},
                "6": {"libur":false,"masuk_mulai":"06:00","masuk_akhir":"07:15","masuk_tutup":"07:30","pulang_mulai":"15:00","pulang_akhir":"17:00","tutup_sistem":"18:00"},
                "7": {"libur":true,"masuk_mulai":"06:00","masuk_akhir":"07:15","masuk_tutup":"07:30","pulang_mulai":"15:00","pulang_akhir":"17:00","tutup_sistem":"18:00"}
            };

            const [rows] = await db.query('SELECT * FROM konfigurasi');
            const config = {
                jam_masuk_mulai: '06:00',
                jam_masuk_akhir: '07:15',
                jam_masuk_tutup: '07:30',
                jam_pulang_mulai: '15:00',
                jam_pulang_akhir: '17:00',
                jam_tutup_sistem: '18:00',
                jadwal_harian: defaultJadwal,
                mode_absen: 'masuk_pulang',
                school_lat: -6.299100,
                school_lng: 106.804200,
                school_radius: 150,
                geofence_mandiri: true,
                geofence_scanner: false,
                geofence_daftar_hadir: false,
                biometric_face_mandiri: true,
                school_name: 'SIHADIR',
                school_subbrand: 'by SIHADIR',
                school_logo: '/assets/logo-sihadir.png',
                mandiri_masuk_buka: '04:30',
                mandiri_masuk_tutup: '07:30',
                mandiri_pulang_buka: '15:00',
                mandiri_pulang_tutup: '18:00'
            };

            rows.forEach(r => {
                if (r.kunci === 'jadwal_harian') {
                    try { config.jadwal_harian = JSON.parse(r.nilai); } catch(e) {}
                } else if (r.kunci === 'school_lat' || r.kunci === 'school_lng') {
                    config[r.kunci] = parseFloat(r.nilai);
                } else if (r.kunci === 'school_radius' || r.kunci === 'school_radius_meter') {
                    config.school_radius = parseInt(r.nilai, 10);
                } else if (r.kunci.startsWith('geofence_') || r.kunci === 'biometric_face_mandiri') {
                    config[r.kunci] = r.nilai === 'true' || r.nilai === true || r.nilai === '1';
                } else {
                    config[r.kunci] = r.nilai;
                }
            });

            return { success: true, data: config };
        } catch (err) {
            return { success: false, message: err.message };
        }
    },

    async saveAppConfig(newConfig) {
        try {
            if (!newConfig) return { success: false, message: 'Data konfigurasi kosong' };
            for (const [k, v] of Object.entries(newConfig)) {
                if (k === 'school_subbrand') continue; // Lock platform identity 'by SIHADIR'
                const val = typeof v === 'object' ? JSON.stringify(v) : String(v);
                await db.query("REPLACE INTO konfigurasi (kunci, nilai, keterangan) VALUES (?, ?, 'Updated via web')", [k, val]);
                if (k === 'school_radius') {
                    await db.query("REPLACE INTO konfigurasi (kunci, nilai, keterangan) VALUES ('school_radius_meter', ?, 'Updated via web')", [val]);
                } else if (k === 'school_radius_meter') {
                    await db.query("REPLACE INTO konfigurasi (kunci, nilai, keterangan) VALUES ('school_radius', ?, 'Updated via web')", [val]);
                }
            }
            return { success: true, message: 'Konfigurasi berhasil disimpan.' };
        } catch (err) {
            return { success: false, message: err.message };
        }
    },

    /**
     * Upload Logo Kustom Sekolah Mitra (White-Label Branding)
     */
    async uploadSchoolLogo(token, base64Data) {
        try {
            if (!token) return { success: false, message: 'Sesi tidak valid.' };
            const [sess] = await db.query("SELECT role FROM sessions WHERE token = ? AND role = 'admin' LIMIT 1", [token]);
            if (sess.length === 0) return { success: false, message: 'Hanya Admin yang dapat mengubah logo instansi.' };
            if (!base64Data) return { success: false, message: 'Data gambar logo kosong.' };

            const match = String(base64Data).match(/^data:image\/(png|jpeg|jpg|svg\+xml|webp);base64,(.+)$/i);
            if (!match) return { success: false, message: 'Format file tidak valid. Gunakan PNG, JPG, SVG, atau WebP.' };

            const ext = match[1].toLowerCase().includes('svg') ? 'svg' : (match[1].toLowerCase() === 'jpeg' ? 'jpg' : match[1].toLowerCase());
            const buffer = Buffer.from(match[2], 'base64');
            if (buffer.length > 2 * 1024 * 1024) {
                return { success: false, message: 'Ukuran logo maksimal 2 MB.' };
            }

            const assetsDir = path.join(__dirname, '..', '..', 'public', 'assets');
            if (!fs.existsSync(assetsDir)) fs.mkdirSync(assetsDir, { recursive: true });

            const filename = `custom-logo-${Date.now()}.${ext}`;
            const filepath = path.join(assetsDir, filename);
            fs.writeFileSync(filepath, buffer);

            const logoUrl = `/assets/${filename}`;
            await db.query("REPLACE INTO konfigurasi (kunci, nilai, keterangan) VALUES ('school_logo', ?, 'Custom partner logo')", [logoUrl]);

            return { success: true, logoUrl, message: 'Logo instansi berhasil diperbarui!' };
        } catch (err) {
            return { success: false, message: 'Gagal menyimpan logo: ' + err.message };
        }
    },

    /**
     * Reset Logo Instansi ke Default SIHADIR
     */
    async resetSchoolLogo(token) {
        try {
            if (!token) return { success: false, message: 'Sesi tidak valid.' };
            const [sess] = await db.query("SELECT role FROM sessions WHERE token = ? AND role = 'admin' LIMIT 1", [token]);
            if (sess.length === 0) return { success: false, message: 'Hanya Admin yang dapat mereset logo.' };

            const defaultLogo = '/assets/logo-sihadir.png';
            await db.query("REPLACE INTO konfigurasi (kunci, nilai, keterangan) VALUES ('school_logo', ?, 'Default SIHADIR logo')", [defaultLogo]);
            return { success: true, logoUrl: defaultLogo, message: 'Logo dikembalikan ke default SIHADIR.' };
        } catch (err) {
            return { success: false, message: err.message };
        }
    },

    /**
     * Monitoring Realtime Absensi Siswa Hari Ini
     */
    async getMonitoringRealtime(filterKelas = null) {
        try {
            const today = getTodayString();
            let sql = `
                SELECT 
                    s.nisn, s.nama, s.kelas, 
                    a.jam_masuk as jamDatang, 
                    a.jam_pulang as jamPulang, 
                    a.status,
                    a.catatan
                FROM siswa s
                LEFT JOIN absensi a ON s.nisn = a.nisn AND a.tanggal = ?
                WHERE (s.status = 'aktif' OR s.status IS NULL)
            `;
            const params = [today];

            if (filterKelas && filterKelas !== 'Semua' && filterKelas !== 'ALL') {
                const list = String(filterKelas).split(',').map(k => k.trim()).filter(Boolean);
                if (list.length > 0) {
                    sql += ` AND s.kelas IN (?)`;
                    params.push(list);
                }
            }

            sql += ` ORDER BY s.kelas ASC, s.nama ASC`;

            const [batasLate, [rows]] = await Promise.all([
                this.getBatasLateHariIni(),
                db.query(sql, params)
            ]);

            const batasLateHm = batasLate.substring(0, 5);
            const [bH, bM] = batasLateHm.split(':').map(Number);

            const result = rows.map(r => {
                let rawStatus = r.status || '';
                let displayStatus = rawStatus || 'Belum Absen';
                if (displayStatus === 'Terlambat') {
                    displayStatus = 'Hadir';
                }
                let keteranganWaktu = '-';

                // Prioritaskan catatan yang sudah tersimpan di database (misal: "Tepat Waktu (Input: Mandiri GPS 45m)", UKS, Dispen, dsb)
                if (r.catatan && String(r.catatan).trim() !== '' && String(r.catatan).trim() !== '-') {
                    keteranganWaktu = r.catatan;
                    if (!displayStatus || displayStatus === 'Belum Absen' || displayStatus === 'Terlambat') {
                        displayStatus = 'Hadir';
                    }
                } else if (r.jamDatang && r.jamDatang !== '-') {
                    const jamD = String(r.jamDatang).substring(0, 5);
                    const [jH, jM] = jamD.split(':').map(Number);
                    const diffMin = (jH * 60 + jM) - (bH * 60 + bM);

                    if (diffMin > 0) {
                        keteranganWaktu = `Terlambat (${diffMin} m)`;
                    } else {
                        keteranganWaktu = 'Tepat Waktu';
                    }

                    if (!displayStatus || displayStatus === 'Belum Absen' || displayStatus === 'Terlambat') {
                        displayStatus = 'Hadir';
                    }
                } else if (rawStatus === 'Terlambat') {
                    displayStatus = 'Hadir';
                    keteranganWaktu = 'Terlambat';
                } else if (rawStatus === 'Hadir') {
                    keteranganWaktu = 'Tepat Waktu';
                }

                return {
                    nama: r.nama,
                    nisn: r.nisn,
                    kelas: r.kelas,
                    jamDatang: r.jamDatang || '-',
                    jamPulang: r.jamPulang || '-',
                    status: displayStatus,
                    keterangan: keteranganWaktu
                };
            });

            return { success: true, data: result };
        } catch (err) {
            console.error('getMonitoringRealtime error:', err);
            return { success: true, data: [] };
        }
    },

    /**
     * Ambil Hari Libur
     */
    async getHariLibur() {
        try {
            const [rows] = await db.query('SELECT tanggal, keterangan FROM hari_libur ORDER BY tanggal DESC');
            const data = rows.map(r => ({
                tanggal: r.tanggal instanceof Date ? r.tanggal.toISOString().split('T')[0] : String(r.tanggal),
                keterangan: r.keterangan
            }));
            return { success: true, data };
        } catch (err) {
            return { success: true, data: [] };
        }
    },

    /**
     * Riwayat Scan Petugas OSIS / Gerbang
     */
    async getRiwayatScanOsis(tanggal) {
        try {
            const today = getTodayString();
            const targetTgl = tanggal || today;

            const [rows] = await db.query(
                `SELECT id, tanggal, nisn, nama, kelas, status, jam_masuk, jam_pulang, metode_masuk, petugas_masuk, catatan
                 FROM absensi 
                 WHERE tanggal = ?
                 ORDER BY jam_masuk DESC`,
                [targetTgl]
            );

            let stats = { total: 0, tepatWaktu: 0, terlambat: 0, pulang: 0 };
            const list = rows.map((r, i) => {
                stats.total++;
                const isTerlambat = r.status === 'Terlambat' || String(r.catatan || '').toLowerCase().includes('terlambat');
                if (isTerlambat) stats.terlambat++;
                else stats.tepatWaktu++;
                if (r.jam_pulang) stats.pulang++;

                return {
                    rowIndex: i + 1,
                    nisn: r.nisn,
                    nama: r.nama,
                    kelas: r.kelas,
                    jamDatang: r.jam_masuk || '-',
                    jamPulang: r.jam_pulang || '-',
                    status: (r.status === 'Sakit' || r.status === 'Izin' || r.status === 'Alpa') ? r.status : 'Hadir',
                    keterangan: r.catatan || (isTerlambat ? 'Terlambat' : 'Tepat Waktu'),
                    petugas: r.petugas_masuk || 'Petugas'
                };
            });

            return { success: true, data: list, stats };
        } catch (err) {
            return { success: true, data: [], stats: { total: 0, tepatWaktu: 0, terlambat: 0, pulang: 0 } };
        }
    },

    /**
     * Rekap Data Transaksi Absensi
     */
    async getAbsensiList(filter = {}) {
        try {
            let sql = `
                SELECT 
                    a.id, a.tanggal, a.nisn, a.nama, a.kelas, 
                    a.status, a.jam_masuk, a.jam_pulang, a.metode_masuk, a.catatan
                FROM absensi a
                WHERE 1=1
            `;
            const params = [];

            if (filter.tanggalMulai) {
                sql += ' AND a.tanggal >= ?';
                params.push(filter.tanggalMulai);
            }
            if (filter.tanggalAkhir) {
                sql += ' AND a.tanggal <= ?';
                params.push(filter.tanggalAkhir);
            }
            if (filter.kelas && filter.kelas !== 'Semua' && filter.kelas !== 'ALL') {
                const kList = String(filter.kelas).split(',').map(k => k.trim()).filter(Boolean);
                if (kList.length > 0) {
                    sql += ' AND a.kelas IN (?)';
                    params.push(kList);
                }
            }
            if (filter.nisn) {
                const cleanNisnFilter = String(filter.nisn).trim();
                sql += ' AND (a.nisn = ? OR TRIM(LEADING "0" FROM a.nisn) = TRIM(LEADING "0" FROM ?))';
                params.push(cleanNisnFilter, cleanNisnFilter);
            }

            // Default limit 5000 agar seluruh data siswa sekolah (853+ siswa) terbaca utuh tanpa terpotong
            const queryLimit = (filter.limit && parseInt(filter.limit, 10)) || 5000;
            sql += ` ORDER BY a.tanggal DESC, a.kelas ASC, a.nama ASC LIMIT ${queryLimit}`;

            const [rows] = await db.query(sql, params);

            const data = rows.map(r => ({
                tanggal: normalizeDateStr(r.tanggal),
                nisn: r.nisn,
                nama: r.nama,
                kelas: r.kelas,
                status: r.status,
                jamDatang: r.jam_masuk || '-',
                jamPulang: r.jam_pulang || '-',
                metode: r.metode_masuk,
                catatan: r.catatan || '-',
                keterangan: r.catatan || '-'
            }));

            return { success: true, data };
        } catch (err) {
            return { success: true, data: [] };
        }
    },

    /**
     * Ambil Status Daftar Hadir per Kelas & Tanggal
     */
    async getDaftarHadirByKelasAndTanggal(kelas, tanggal) {
        try {
            let sql = 'SELECT nisn, status, jam_masuk, jam_pulang, catatan, flag_anomali FROM absensi WHERE tanggal = ?';
            const params = [tanggal];
            const returnAll = !kelas || String(kelas).trim() === '' || String(kelas).trim().toUpperCase() === 'SEMUA';
            if (!returnAll) {
                sql += ' AND kelas = ?';
                params.push(kelas);
            }
            const [rows] = await db.query(sql, params);
            const result = {};
            rows.forEach(r => {
                let jam = r.jam_masuk ? String(r.jam_masuk).substring(0, 5) : '';
                const ket = String(r.catatan || '');
                let flag = null;
                let flagNote = '';
                if (r.flag_anomali === 1 || ket.includes('Anomali:')) {
                    flag = 'anomali';
                } else if (ket.includes('Sakit di Sekolah') || ket.includes('UKS')) {
                    flag = 'sakit_uks';
                    const matchUks = ket.match(/\[Sakit di Sekolah \(UKS\):\s*([^\]]+)\]/i);
                    if (matchUks) flagNote = matchUks[1].trim();
                } else if (ket.includes('Kegiatan Luar') || ket.includes('Dispen')) {
                    flag = 'kegiatan_luar';
                    const matchDispen = ket.match(/\[Kegiatan Luar \/ Dispen:\s*([^\]]+)\]/i);
                    if (matchDispen) flagNote = matchDispen[1].trim();
                }

                let normalizedStatus = String(r.status || '').toLowerCase();
                if (normalizedStatus === 'terlambat') normalizedStatus = 'hadir';

                result[r.nisn] = {
                    status: normalizedStatus,
                    jamDatang: jam,
                    hasJamDatang: true,
                    keterangan: ket,
                    flag: flag,
                    flagNote: flagNote
                };
            });
            return { success: true, data: result };
        } catch (err) {
            return { success: false, message: err.message, data: {} };
        }
    },

    /**
     * Ambil Detail Masuk + Pulang per Kelas & Tanggal
     */
    async getDaftarHadirDetailByKelasAndTanggal(kelas, tanggal) {
        try {
            let sql = 'SELECT id, nisn, status, jam_masuk, jam_pulang, catatan, flag_anomali FROM absensi WHERE tanggal = ?';
            const params = [tanggal];
            const returnAll = !kelas || String(kelas).trim() === '' || String(kelas).trim().toUpperCase() === 'SEMUA';
            if (!returnAll) {
                sql += ' AND kelas = ?';
                params.push(kelas);
            }
            const [rows] = await db.query(sql, params);
            const result = {};
            rows.forEach(r => {
                let jamDatang = r.jam_masuk ? String(r.jam_masuk).substring(0, 5) : '';
                let jamPulang = r.jam_pulang ? String(r.jam_pulang).substring(0, 5) : '';
                const ket = String(r.catatan || '');
                let flag = null;
                let flagNote = '';
                if (r.flag_anomali === 1 || ket.includes('Anomali:')) {
                    flag = 'anomali';
                } else if (ket.includes('Sakit di Sekolah') || ket.includes('UKS')) {
                    flag = 'sakit_uks';
                    const matchUks = ket.match(/\[Sakit di Sekolah \(UKS\):\s*([^\]]+)\]/i);
                    if (matchUks) flagNote = matchUks[1].trim();
                } else if (ket.includes('Kegiatan Luar') || ket.includes('Dispen')) {
                    flag = 'kegiatan_luar';
                    const matchDispen = ket.match(/\[Kegiatan Luar \/ Dispen:\s*([^\]]+)\]/i);
                    if (matchDispen) flagNote = matchDispen[1].trim();
                }

                let normalizedStatus = String(r.status || '').toLowerCase();
                if (normalizedStatus === 'terlambat') normalizedStatus = 'hadir';

                result[r.nisn] = {
                    status: normalizedStatus,
                    jamDatang,
                    jamPulang,
                    rowIndex: r.id,
                    keterangan: ket,
                    flag: flag,
                    flagNote: flagNote
                };
            });
            return { success: true, data: result };
        } catch (err) {
            return { success: false, message: err.message, data: {} };
        }
    },

    /**
     * Set Flag Kehadiran Siswa: Anomali (Titip Absen), Sakit UKS, Kegiatan Luar / Dispen, atau Reset
     */
    async setFlagKehadiran(nisn, kelas, tanggal, flagType, catatan, namaPengirim) {
        try {
            const cleanNisn = String(nisn).trim();
            const filterKelas = (kelas && kelas !== 'SEMUA') ? kelas : null;
            const cleanNote = String(catatan || '').trim();
            const pengirim = String(namaPengirim || 'Guru').trim();

            let sql = 'SELECT * FROM absensi WHERE tanggal = ? AND nisn = ?';
            const params = [tanggal, cleanNisn];
            if (filterKelas) {
                sql += ' AND kelas = ?';
                params.push(filterKelas);
            }
            sql += ' LIMIT 1';

            const [rows] = await db.query(sql, params);
            if (rows.length === 0) {
                return { success: false, message: 'Data absensi siswa ini untuk tanggal tersebut tidak ditemukan.' };
            }

            const row = rows[0];
            const namaSiswa = row.nama || 'Siswa';
            const statusSaatIni = row.status || 'Hadir';
            let existingKet = String(row.catatan || '').trim();

            // Bersihkan tag flag lama jika ada untuk overwrite flag baru
            existingKet = existingKet.replace(/\[Sakit di Sekolah \(UKS\):[^\]]*\]\s*&?\s*/gi, '')
                                     .replace(/\[Kegiatan Luar \/ Dispen:[^\]]*\]\s*&?\s*/gi, '')
                                     .replace(/Anomali:[^&]*&?\s*/gi, '')
                                     .trim();

            let statusFinal = statusSaatIni;
            let ketBaru = '';
            let msgSukses = '';
            let flagAnomali = 0;

            if (flagType === 'anomali') {
                statusFinal = 'Alpa';
                flagAnomali = 1;
                const detailAnomali = `Anomali: ditandai tidak hadir fisik (titip absen), diubah manual dari ${statusSaatIni} oleh ${pengirim}`;
                ketBaru = existingKet ? `${detailAnomali} & ${existingKet}` : detailAnomali;
                msgSukses = `${namaSiswa} berhasil ditandai Anomali (Status diubah jadi Alpa).`;
            } else if (flagType === 'sakit_uks') {
                statusFinal = 'Hadir';
                flagAnomali = 0;
                const detailUks = `[Sakit di Sekolah (UKS): ${cleanNote || 'Istirahat di UKS / Dipulangkan'}] (Input: ${pengirim})`;
                ketBaru = existingKet ? `${detailUks} & ${existingKet}` : detailUks;
                msgSukses = `${namaSiswa} berhasil ditandai Sakit di Sekolah (UKS).`;
            } else if (flagType === 'kegiatan_luar') {
                statusFinal = 'Hadir';
                flagAnomali = 0;
                const detailDispen = `[Kegiatan Luar / Dispen: ${cleanNote || 'Tugas / Dispensasi Sekolah'}] (Input: ${pengirim})`;
                ketBaru = existingKet ? `${detailDispen} & ${existingKet}` : detailDispen;
                msgSukses = `${namaSiswa} berhasil ditandai Kegiatan Luar / Dispensasi.`;
            } else if (flagType === 'reset') {
                statusFinal = 'Hadir';
                flagAnomali = 0;
                ketBaru = existingKet;
                msgSukses = `Flag catatan untuk ${namaSiswa} berhasil direset.`;
            } else {
                return { success: false, message: 'Jenis flag tidak valid.' };
            }

            await db.query(
                'UPDATE absensi SET status = ?, catatan = ?, flag_anomali = ? WHERE id = ?',
                [statusFinal, ketBaru, flagAnomali, row.id]
            );

            return {
                success: true,
                nama: namaSiswa,
                status: statusFinal.toLowerCase(),
                flag: flagType,
                flagNote: cleanNote,
                keterangan: ketBaru,
                message: msgSukses
            };
        } catch (err) {
            console.error('setFlagKehadiran error:', err);
            return { success: false, message: 'Gagal set flag kehadiran: ' + err.message };
        }
    },

    async tandaiAnomaliAlpa(nisn, kelas, tanggal, namaPengirim) {
        return this.setFlagKehadiran(nisn, kelas, tanggal, 'anomali', '', namaPengirim);
    },

    /**
     * Submit Daftar Hadir oleh Guru / Piket
     */
    async submitDaftarHadirGuru(dataList, tanggal, namaPengirim) {
        try {
            if (!Array.isArray(dataList) || dataList.length === 0) {
                return { success: false, message: 'Data absensi kosong.' };
            }
            const batasLate = await this.getBatasLateHariIni();
            const nowTime = getNowTimeString();
            const isLate = nowTime.substring(0, 5) > batasLate.substring(0, 5);

            for (const item of dataList) {
                const nisn = item.nisn;
                let status = item.status || 'Hadir';
                let catatan = item.catatan || item.keterangan || '';

                const inputLabel = namaPengirim || 'Guru';
                if (status.toLowerCase() === 'hadir' || status.toLowerCase() === 'terlambat') {
                    status = 'Hadir';
                    if (!catatan) {
                        catatan = isLate ? `Terlambat (Input: ${inputLabel})` : `Tepat Waktu (Input: ${inputLabel})`;
                    } else if (!catatan.includes('(Input:')) {
                        catatan = `${catatan} (Input: ${inputLabel})`;
                    }
                } else {
                    if (catatan && !catatan.includes('(Input:')) {
                        catatan = `${catatan} (Input: ${inputLabel})`;
                    } else if (!catatan) {
                        catatan = `${status} (Input: ${inputLabel})`;
                    }
                }

                const [sRows] = await db.query('SELECT nama, kelas FROM siswa WHERE nisn = ? LIMIT 1', [nisn]);
                const sNama = sRows.length > 0 ? sRows[0].nama : (item.nama || '-');
                const sKelas = sRows.length > 0 ? sRows[0].kelas : (item.kelas || '-');

                await db.query(
                    `INSERT INTO absensi (tanggal, nisn, nama, kelas, status, jam_masuk, metode_masuk, petugas_masuk, catatan)
                     VALUES (?, ?, ?, ?, ?, ?, 'Guru / Piket', ?, ?)
                     ON DUPLICATE KEY UPDATE 
                        status = VALUES(status), 
                        catatan = VALUES(catatan),
                        petugas_masuk = VALUES(petugas_masuk)`,
                    [tanggal, nisn, sNama, sKelas, status, nowTime, inputLabel, catatan]
                );
            }
            return { success: true, message: `Berhasil menyimpan absensi ${dataList.length} siswa.` };
        } catch (err) {
            return { success: false, message: 'Gagal simpan daftar hadir: ' + err.message };
        }
    },

    /**
     * Submit Pulang Siswa oleh Guru
     */
    async submitPulangGuru(pulangList, tanggal, namaPengirim) {
        try {
            if (!Array.isArray(pulangList) || pulangList.length === 0) {
                return { success: false, message: 'Daftar pulang kosong.' };
            }
            const nowTime = getNowTimeString();
            const inputLabel = namaPengirim || 'Guru';
            for (const item of pulangList) {
                const nisn = item.nisn;
                const jamPulang = item.jamPulang || nowTime;
                const [exist] = await db.query('SELECT id, catatan FROM absensi WHERE tanggal = ? AND nisn = ? LIMIT 1', [tanggal, nisn]);
                if (exist.length > 0) {
                    let ketSaatIni = exist[0].catatan || '';
                    let ketBaru = ketSaatIni;
                    if (!ketSaatIni.includes('& Pulang')) {
                        ketBaru = ketSaatIni ? `${ketSaatIni} & Pulang (Input: ${inputLabel})` : `Pulang (Input: ${inputLabel})`;
                    }
                    await db.query(
                        `UPDATE absensi SET jam_pulang = ?, petugas_pulang = ?, catatan = ? WHERE id = ?`,
                        [jamPulang, inputLabel, ketBaru, exist[0].id]
                    );
                }
            }
            return { success: true, message: `Absen pulang ${pulangList.length} siswa berhasil disimpan.` };
        } catch (err) {
            return { success: false, message: 'Gagal simpan pulang guru: ' + err.message };
        }
    },

    /**
     * Catat Pulang 1 Siswa
     */
    async submitPulangSatu(nisn, kelas, tanggal, namaPengirim) {
        try {
            const cleanNisn = String(nisn || '').trim();
            const nowTime = getNowTimeString();
            const inputLabel = namaPengirim || 'Guru';

            // Ambil data siswa untuk mendapatkan nama & kelas akurat
            const [sRows] = await db.query(
                'SELECT nama, kelas FROM siswa WHERE nisn = ? OR TRIM(LEADING "0" FROM nisn) = TRIM(LEADING "0" FROM ?) LIMIT 1',
                [cleanNisn, cleanNisn]
            );
            const sNama = sRows.length > 0 ? sRows[0].nama : cleanNisn;
            const sKelas = sRows.length > 0 ? sRows[0].kelas : (kelas || '-');

            const [exist] = await db.query('SELECT id, nama, kelas, jam_pulang, catatan FROM absensi WHERE tanggal = ? AND nisn = ? LIMIT 1', [tanggal, cleanNisn]);
            if (exist.length > 0) {
                const row = exist[0];
                const finalNama = row.nama || sNama;
                const finalKelas = row.kelas || sKelas;
                if (row.jam_pulang) {
                    return { success: false, message: `${finalNama} sudah tercatat pulang (${row.jam_pulang}).` };
                }
                let ketSaatIni = row.catatan || '';
                let ketBaru = ketSaatIni;
                if (!ketSaatIni.includes('& Pulang')) {
                    ketBaru = ketSaatIni ? `${ketSaatIni} & Pulang (Input: ${inputLabel})` : `Pulang (Input: ${inputLabel})`;
                }
                await db.query(
                    'UPDATE absensi SET jam_pulang = ?, petugas_pulang = ?, catatan = ? WHERE id = ?',
                    [nowTime, inputLabel, ketBaru, row.id]
                );
                return {
                    success: true,
                    nama: finalNama,
                    kelas: finalKelas,
                    jamPulang: nowTime,
                    message: `${finalNama} berhasil dicatat pulang (${nowTime})`
                };
            } else {
                const catatanPulang = `Pulang (Input: ${inputLabel})`;
                await db.query(
                    `INSERT INTO absensi (tanggal, nisn, nama, kelas, status, jam_pulang, metode_masuk, petugas_pulang, catatan)
                     VALUES (?, ?, ?, ?, 'Hadir', ?, 'Scan QR Pulang', ?, ?)`,
                    [tanggal, cleanNisn, sNama, sKelas, nowTime, inputLabel, catatanPulang]
                );
                return {
                    success: true,
                    nama: sNama,
                    kelas: sKelas,
                    jamPulang: nowTime,
                    message: `${sNama} berhasil dicatat pulang (${nowTime})`
                };
            }
        } catch (err) {
            console.error('submitPulangSatu error:', err);
            return { success: false, message: err.message };
        }
    },

    /**
     * Update Status Absensi Siswa oleh Guru / Admin / Piket
     */
    async updateAbsensiStatus(token, nisn, nama, kelas, newStatus) {
        try {
            if (!token) return { success: false, message: 'Sesi tidak valid.' };
            const [sessRows] = await db.query('SELECT * FROM sessions WHERE token = ? AND role IN ("guru", "admin", "piket") LIMIT 1', [token]);
            if (sessRows.length === 0) return { success: false, message: 'Anda tidak memiliki hak akses untuk mengubah status presensi.' };

            const cleanNisn = String(nisn).trim();
            const today = getTodayString();
            const nowTime = getNowTimeString();
            const editorName = sessRows[0].nama || sessRows[0].username || 'Guru';

            // Cek apakah sudah ada record absensi hari ini
            const [rows] = await db.query('SELECT * FROM absensi WHERE tanggal = ? AND nisn = ? LIMIT 1', [today, cleanNisn]);

            if (rows.length > 0) {
                if (newStatus === 'Belum Absen') {
                    await db.query('DELETE FROM absensi WHERE id = ?', [rows[0].id]);
                } else {
                    await db.query(
                        `UPDATE absensi SET status = ?, petugas_masuk = ? WHERE id = ?`,
                        [newStatus, editorName, rows[0].id]
                    );
                }
            } else {
                if (newStatus !== 'Belum Absen') {
                    let jamDatang = null;
                    if (newStatus === 'Hadir') {
                        jamDatang = nowTime;
                    }
                    const catatan = newStatus === 'Hadir' ? 'Diubah Manual' : newStatus;
                    await db.query(
                        `INSERT INTO absensi (tanggal, nisn, nama, kelas, status, jam_masuk, metode_masuk, petugas_masuk, catatan)
                         VALUES (?, ?, ?, ?, ?, ?, 'Manual', ?, ?)`,
                        [today, cleanNisn, nama, kelas, newStatus, jamDatang, editorName, catatan]
                    );
                }
            }

            return { success: true, message: `Status presensi ${nama} berhasil diubah menjadi ${newStatus}.` };
        } catch (err) {
            console.error('updateAbsensiStatus error:', err);
            return { success: false, message: 'Gagal update status: ' + err.message };
        }
    },

    /**
     * Ambil Template WhatsApp
     */
    async getWaTemplate(token, tipe) {
        try {
            const tipeKey = tipe === 'pulang' ? 'pulang' : 'absen';
            const [rows] = await db.query('SELECT header, footer FROM template_text WHERE tipe = ? LIMIT 1', [tipeKey]);
            if (rows.length > 0) {
                return { success: true, data: { header: rows[0].header || '', footer: rows[0].footer || '' } };
            }
            return { success: true, data: { header: '', footer: '' } };
        } catch (err) {
            return { success: true, data: { header: '', footer: '' } };
        }
    },

    /**
     * Simpan Template WhatsApp
     */
    async saveWaTemplate(token, tipe, header, footer) {
        try {
            const tipeKey = tipe === 'pulang' ? 'pulang' : 'absen';
            await db.query(
                'REPLACE INTO template_text (tipe, header, footer) VALUES (?, ?, ?)',
                [tipeKey, header || '', footer || '']
            );
            return { success: true, message: `Template ${tipeKey} berhasil disimpan.` };
        } catch (err) {
            return { success: false, message: 'Gagal simpan template: ' + err.message };
        }
    },

    /**
     * Ambil Data Rekap Bulanan (Matriks Kalender Presensi)
     */
    async getMonthlyReportData(bulan, tahun, kelasFilter) {
        try {
            const year = parseInt(tahun, 10) || new Date().getFullYear();
            const month = parseInt(bulan, 10) || 0; // 0 = Jan, 11 = Dec
            const daysInMonth = new Date(year, month + 1, 0).getDate();

            // 1. Ambil Hari Libur Khusus dari tabel hari_libur
            const [liburRows] = await db.query('SELECT tanggal, keterangan FROM hari_libur');
            const holidayMap = {};
            liburRows.forEach(r => {
                const tStr = r.tanggal instanceof Date ? r.tanggal.toISOString().split('T')[0] : String(r.tanggal).substring(0, 10);
                holidayMap[tStr] = r.keterangan || 'Libur';
            });

            // 2. Ambil Jadwal Harian / Libur Rutin dari konfigurasi
            const [cfgRows] = await db.query("SELECT nilai FROM konfigurasi WHERE kunci = 'jadwal_harian' LIMIT 1");
            let jadwalHarian = null;
            if (cfgRows.length > 0) {
                try { jadwalHarian = JSON.parse(cfgRows[0].nilai); } catch(e) {}
            }

            function isHariLiburRutin(jsDay) {
                if (!jadwalHarian) return jsDay === 0; // default Minggu libur
                const key = jsDay === 0 ? '7' : String(jsDay);
                const sc = jadwalHarian[key];
                return !sc || sc.libur === true;
            }

            // 3. Ambil Daftar Siswa berdasarkan filter kelas
            let sSql = 'SELECT nisn, nama, kelas FROM siswa';
            const fKelasList = kelasFilter
                ? String(kelasFilter).split(',').map(k => k.trim()).filter(k => k && k.toUpperCase() !== 'SEMUA')
                : [];
            let sParams = [];
            if (fKelasList.length > 0) {
                sSql += ' WHERE kelas IN (?)';
                sParams.push(fKelasList);
            }
            sSql += ' ORDER BY kelas ASC, nama ASC';
            const [siswaList] = await db.query(sSql, sParams.length > 0 ? [fKelasList] : []);

            // 4. Ambil Absensi Bulan Ini
            const pad = (n) => String(n).padStart(2, '0');
            const startStr = `${year}-${pad(month + 1)}-01`;
            const endStr = `${year}-${pad(month + 1)}-${pad(daysInMonth)}`;

            const [absenRows] = await db.query(
                'SELECT tanggal, nisn, status, catatan FROM absensi WHERE tanggal >= ? AND tanggal <= ?',
                [startStr, endStr]
            );
            const absenMap = {};
            absenRows.forEach(r => {
                const tStr = normalizeDateStr(r.tanggal);
                const rNisn = String(r.nisn || '').trim();
                const noZeroR = rNisn.replace(/^0+/, '');
                absenMap[tStr + '_' + rNisn] = r.status;
                if (noZeroR) absenMap[tStr + '_' + noZeroR] = r.status;
            });

            // Waktu sekarang WIB
            const nowWib = new Date(new Date().toLocaleString("en-US", { timeZone: "Asia/Jakarta" }));
            const todayStr = `${nowWib.getFullYear()}-${pad(nowWib.getMonth() + 1)}-${pad(nowWib.getDate())}`;

            // 5. Susun Matriks Harian & Statistik per Siswa
            const reportData = siswaList.map(sw => {
                let stats = { h: 0, s: 0, i: 0, a: 0, effectiveDays: 0 };
                let dailyCodes = [];

                const swNisn = String(sw.nisn || '').trim();
                const noZeroSw = swNisn.replace(/^0+/, '');

                for (let d = 1; d <= daysInMonth; d++) {
                    const cDate = new Date(year, month, d);
                    const dateStr = `${year}-${pad(month + 1)}-${pad(d)}`;
                    const isLiburRutin = isHariLiburRutin(cDate.getDay());
                    const isHoliday = !!holidayMap[dateStr];
                    const isDayOff = isLiburRutin || isHoliday;
                    let code = '-';

                    if (isDayOff) {
                        code = 'L';
                    } else {
                        const status = absenMap[dateStr + '_' + swNisn] || absenMap[dateStr + '_' + noZeroSw];
                        if (dateStr > todayStr) {
                            code = ''; // Tanggal belum terjadi di bulan berjalan
                        } else {
                            stats.effectiveDays++;
                            const stClean = String(status || '').toLowerCase();
                            if (stClean === 'hadir') {
                                code = 'H';
                                stats.h++;
                            } else if (stClean === 'sakit') {
                                code = 'S';
                                stats.s++;
                            } else if (stClean === 'izin') {
                                code = 'I';
                                stats.i++;
                            } else {
                                code = 'A';
                                stats.a++;
                            }
                        }
                    }

                    dailyCodes.push({ date: d, code: code, isHoliday: isDayOff });
                }

                let percent = 0;
                if (stats.effectiveDays > 0) {
                    percent = Math.round((stats.h / stats.effectiveDays) * 100);
                }

                return {
                    nama: sw.nama,
                    nisn: sw.nisn,
                    kelas: sw.kelas,
                    dailyCodes,
                    stats: { ...stats, percent }
                };
            });

            return {
                success: true,
                data: {
                    daysInMonth,
                    students: reportData
                }
            };
        } catch (err) {
            console.error('getMonthlyReportData error:', err);
            return { success: false, message: 'Gagal memuat rekap bulanan: ' + err.message };
        }
    },

    /**
     * Generate File Excel (.xlsx) untuk Rekap Bulanan, Monitoring, & Laporan Absensi
     */
    async generateExcel(type, filters = {}) {
        try {
            const pad = (n) => String(n).padStart(2, '0');
            const now = new Date();
            const timestamp = `${pad(now.getDate())}-${pad(now.getMonth() + 1)}-${now.getFullYear()}_${pad(now.getHours())}${pad(now.getMinutes())}`;
            const exportsDir = path.join(__dirname, '../../public/exports');
            if (!fs.existsSync(exportsDir)) {
                fs.mkdirSync(exportsDir, { recursive: true, mode: 0o777 });
            }

            let fileName = '';
            const wb = xlsx.utils.book_new();

            if (type === 'laporan_bulanan') {
                const monthNames = ["Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli", "Agustus", "September", "Oktober", "November", "Desember"];
                const bIdx = parseInt(filters.bulan, 10) || 0;
                const thn = parseInt(filters.tahun, 10) || now.getFullYear();
                const klsName = (filters.kelas && filters.kelas !== 'SEMUA') ? `_${filters.kelas}` : '_SemuaKelas';
                fileName = `Rekap_Absensi_${monthNames[bIdx]}_${thn}${klsName}_${timestamp}.xlsx`.replace(/[\s\/]+/g, '_');

                const res = await this.getMonthlyReportData(filters.bulan, filters.tahun, filters.kelas);
                if (!res.success) throw new Error(res.message);

                const data = res.data;
                const rows = [];

                // Header Kalender
                const headerRow = ["No", "Nama Siswa", "NISN", "Kelas"];
                for (let d = 1; d <= data.daysInMonth; d++) {
                    headerRow.push(String(d));
                }
                headerRow.push("H", "S", "I", "A", "%");
                rows.push(headerRow);

                data.students.forEach((sw, idx) => {
                    const r = [idx + 1, sw.nama, sw.nisn, sw.kelas];
                    sw.dailyCodes.forEach(dc => r.push(dc.code));
                    r.push(sw.stats.h, sw.stats.s, sw.stats.i, sw.stats.a, `${sw.stats.percent}%`);
                    rows.push(r);
                });

                const ws = xlsx.utils.aoa_to_sheet(rows);
                const cols = [{ wch: 6 }, { wch: 32 }, { wch: 16 }, { wch: 14 }];
                for (let d = 1; d <= data.daysInMonth; d++) {
                    cols.push({ wch: 4.5 });
                }
                cols.push({ wch: 6 }, { wch: 6 }, { wch: 6 }, { wch: 6 }, { wch: 8 });
                ws['!cols'] = cols;
                xlsx.utils.book_append_sheet(wb, ws, "Rekap Bulanan");

            } else if (type === 'monitoring') {
                fileName = `Monitoring_Realtime_${filters.tanggalMulai || 'HariIni'}_${timestamp}.xlsx`.replace(/[\s\/]+/g, '_');

                const tglStart = filters.tanggalMulai || getTodayString();
                const tglEnd = filters.tanggalAkhir || tglStart;
                let sql = `
                    SELECT a.tanggal, a.nisn, a.nama, a.kelas, a.jam_masuk, a.jam_pulang, a.catatan, a.status, a.metode_masuk
                    FROM absensi a
                    WHERE a.tanggal >= ? AND a.tanggal <= ?
                `;
                const params = [tglStart, tglEnd];
                if (filters.kelas && filters.kelas !== 'SEMUA') {
                    sql += ' AND a.kelas = ?';
                    params.push(filters.kelas);
                }
                sql += ' ORDER BY a.tanggal DESC, a.kelas ASC, a.nama ASC';
                const [absenRows] = await db.query(sql, params);

                const rowsLog = [["No", "Tanggal", "NISN", "Nama Siswa", "Kelas", "Jam Datang", "Jam Pulang", "Metode", "Keterangan", "Status"]];
                absenRows.forEach((r, idx) => {
                    const tgl = normalizeDateStr(r.tanggal);
                    rowsLog.push([
                        idx + 1, tgl, r.nisn, r.nama, r.kelas,
                        r.jam_masuk || '-', r.jam_pulang || '-', r.metode_masuk || '-',
                        r.catatan || '-', r.status || '-'
                    ]);
                });

                const ws1 = xlsx.utils.aoa_to_sheet(rowsLog);
                xlsx.utils.book_append_sheet(wb, ws1, "Data Monitoring");

            } else {
                // type === 'laporan_absensi'
                fileName = `Laporan_Absensi_${filters.tanggalMulai || 'HariIni'}_sd_${filters.tanggalAkhir || 'HariIni'}_${timestamp}.xlsx`.replace(/[\s\/]+/g, '_');

                const tglStart = filters.tanggalMulai || getTodayString();
                const tglEnd = filters.tanggalAkhir || tglStart;
                let sql = `
                    SELECT a.tanggal, a.nisn, a.nama, a.kelas, a.jam_masuk, a.jam_pulang, a.catatan, a.status, a.metode_masuk
                    FROM absensi a
                    WHERE a.tanggal >= ? AND a.tanggal <= ?
                `;
                const params = [tglStart, tglEnd];
                if (filters.kelas && filters.kelas !== 'SEMUA') {
                    sql += ' AND a.kelas = ?';
                    params.push(filters.kelas);
                }
                sql += ' ORDER BY a.tanggal ASC, a.kelas ASC, a.nama ASC';
                const [absenRows] = await db.query(sql, params);

                const rowsLog = [["No", "Tanggal", "NISN", "Nama Siswa", "Kelas", "Jam Datang", "Jam Pulang", "Metode", "Keterangan", "Status"]];
                absenRows.forEach((r, idx) => {
                    const tgl = normalizeDateStr(r.tanggal);
                    rowsLog.push([
                        idx + 1, tgl, r.nisn, r.nama, r.kelas,
                        r.jam_masuk || '-', r.jam_pulang || '-', r.metode_masuk || '-',
                        r.catatan || '-', r.status || '-'
                    ]);
                });

                const ws = xlsx.utils.aoa_to_sheet(rowsLog);
                xlsx.utils.book_append_sheet(wb, ws, "Laporan Absensi");
            }

            const filePath = path.join(exportsDir, fileName);
            xlsx.writeFile(wb, filePath);

            return {
                success: true,
                url: `/exports/${fileName}`,
                fileName
            };
        } catch (err) {
            console.error('generateExcel error:', err);
            return { success: false, message: 'Gagal generate Excel: ' + err.message };
        }
    },

    /**
     * Simpan File Export Client-side (Rekap Sholat, PDF Kartu, dsb) ke Folder Publik
     */
    async saveExportFileToDrive(base64Data, fileName, mimeType, subFolderName) {
        try {
            if (!base64Data) return { success: false, message: 'Data file kosong.' };

            // Validasi keamanan ekstensi file
            let rawName = String(fileName || `export_${Date.now()}`).replace(/[\s\/\\:]+/g, '_');
            const ext = path.extname(rawName).toLowerCase();
            const allowedExts = ['.xlsx', '.xls', '.csv', '.pdf', '.png', '.jpg', '.jpeg', '.txt', '.zip'];
            if (!allowedExts.includes(ext)) {
                rawName += '.pdf';
            }

            const cleanBase64 = String(base64Data).replace(/^data:[^;]+;base64,/, '');
            const buffer = Buffer.from(cleanBase64, 'base64');

            const exportsDir = path.join(__dirname, '..', '..', 'public', 'exports');
            if (!fs.existsSync(exportsDir)) {
                fs.mkdirSync(exportsDir, { recursive: true, mode: 0o755 });
            }

            const safeFileName = path.basename(rawName);
            const filePath = path.join(exportsDir, safeFileName);
            fs.writeFileSync(filePath, buffer);

            return {
                success: true,
                url: `/exports/${safeFileName}`,
                fileName: safeFileName
            };
        } catch (err) {
            console.error('saveExportFileToDrive error:', err);
            return { success: false, message: 'Gagal menyimpan file export: ' + err.message };
        }
    },

    /**
     * Upload File Besar Secara Chunked (Disimpan ke disk temp agar aman untuk multi-instance Passenger)
     */
    async startChunkedUpload(fileName, mimeType, subFolderName) {
        try {
            const uploadId = 'up_' + Date.now() + '_' + Math.random().toString(36).substring(2, 9);
            const sessionDir = path.join(CHUNK_TEMP_DIR, uploadId);
            if (!fs.existsSync(sessionDir)) {
                fs.mkdirSync(sessionDir, { recursive: true, mode: 0o755 });
            }
            fs.writeFileSync(path.join(sessionDir, 'meta.json'), JSON.stringify({
                fileName: String(fileName || 'file_export').replace(/[\s\/]+/g, '_'),
                mimeType,
                createdAt: Date.now()
            }), 'utf8');

            // Bersihkan chunk lama yang tertinggal (> 30 menit) di folder temp
            try {
                const now = Date.now();
                const dirs = fs.readdirSync(CHUNK_TEMP_DIR);
                for (const d of dirs) {
                    const dirPath = path.join(CHUNK_TEMP_DIR, d);
                    const metaFile = path.join(dirPath, 'meta.json');
                    if (fs.existsSync(metaFile)) {
                        const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
                        if (now - meta.createdAt > 30 * 60 * 1000) {
                            fs.rmSync(dirPath, { recursive: true, force: true });
                        }
                    }
                }
            } catch (_) {}

            return { success: true, uploadId };
        } catch (err) {
            console.error('startChunkedUpload error:', err);
            return { success: false, message: 'Gagal mulai upload chunked: ' + err.message };
        }
    },

    async uploadFileChunk(uploadId, chunkIndex, chunkBase64) {
        try {
            if (!uploadId) return { success: false, message: 'ID upload tidak valid.' };
            const sessionDir = path.join(CHUNK_TEMP_DIR, uploadId);
            if (!fs.existsSync(sessionDir)) {
                return { success: false, message: 'Sesi upload tidak ditemukan atau kedaluwarsa.' };
            }
            const chunkPath = path.join(sessionDir, `chunk_${parseInt(chunkIndex, 10)}.part`);
            fs.writeFileSync(chunkPath, chunkBase64, 'utf8');
            return { success: true };
        } catch (err) {
            console.error('uploadFileChunk error:', err);
            return { success: false, message: 'Gagal simpan bagian file: ' + err.message };
        }
    },

    async finishChunkedUpload(uploadId, totalChunks, fileName, mimeType, subFolderName) {
        try {
            if (!uploadId) return { success: false, message: 'ID upload tidak valid.' };
            const sessionDir = path.join(CHUNK_TEMP_DIR, uploadId);
            if (!fs.existsSync(sessionDir)) {
                return { success: false, message: 'Sesi upload tidak ditemukan atau kedaluwarsa.' };
            }

            let meta = {};
            const metaFile = path.join(sessionDir, 'meta.json');
            if (fs.existsSync(metaFile)) {
                try { meta = JSON.parse(fs.readFileSync(metaFile, 'utf8')); } catch (_) {}
            }

            const total = parseInt(totalChunks, 10);
            let fullBase64 = '';
            for (let i = 0; i < total; i++) {
                const chunkPath = path.join(sessionDir, `chunk_${i}.part`);
                if (!fs.existsSync(chunkPath)) {
                    try { fs.rmSync(sessionDir, { recursive: true, force: true }); } catch (_) {}
                    return { success: false, message: `Bagian file ke-${i} hilang atau gagal terkirim.` };
                }
                fullBase64 += fs.readFileSync(chunkPath, 'utf8');
            }

            // Hapus folder chunk temporary setelah penggabungan selesai
            try { fs.rmSync(sessionDir, { recursive: true, force: true }); } catch (_) {}

            const buffer = Buffer.from(fullBase64, 'base64');
            const exportsDir = path.join(__dirname, '..', '..', 'public', 'exports');
            if (!fs.existsSync(exportsDir)) {
                fs.mkdirSync(exportsDir, { recursive: true, mode: 0o755 });
            }

            const safeFileName = String(fileName || meta.fileName || `export_${Date.now()}`).replace(/[\s\/]+/g, '_');
            const filePath = path.join(exportsDir, safeFileName);
            fs.writeFileSync(filePath, buffer);

            return {
                success: true,
                url: `/exports/${safeFileName}`,
                fileName: safeFileName
            };
        } catch (err) {
            console.error('finishChunkedUpload error:', err);
            return { success: false, message: 'Gagal menyelesaikan upload file: ' + err.message };
        }
    }
};

module.exports = absensiController;
