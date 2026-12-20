const fs = require('fs');
const path = require('path');
const db = require('../config/db');
const { hashPassword } = require('../utils/cryptoHelper');

function getLocalPhotoMap() {
    const uploadDir = path.join(__dirname, '..', '..', 'public', 'uploads', 'foto_siswa');
    const map = new Map();
    try {
        if (fs.existsSync(uploadDir)) {
            const files = fs.readdirSync(uploadDir);
            for (const file of files) {
                const ext = path.extname(file).toLowerCase();
                if (['.jpg', '.jpeg', '.png', '.webp'].includes(ext)) {
                    const base = path.basename(file, ext).trim();
                    map.set(base.toLowerCase(), `/uploads/foto_siswa/${file}`);
                    const noZero = base.replace(/^0+/, '');
                    if (noZero) map.set(noZero.toLowerCase(), `/uploads/foto_siswa/${file}`);
                }
            }
        }
    } catch (e) { }
    return map;
}

function resolvePhoto(nisn, dbFotoUrl, localMap) {
    if (!nisn) return dbFotoUrl || '';
    const key = String(nisn).trim().toLowerCase();
    const noZero = key.replace(/^0+/, '');
    const local = localMap.get(key) || localMap.get(noZero);
    return local || dbFotoUrl || '';
}

const siswaController = {
    /**
     * Ambil Daftar Siswa (opsional filter kelas)
     */
    async getSiswaList(filterKelas) {
        try {
            let sql = `SELECT nisn, nama, kelas, 
                              jenis_kelamin, jenis_kelamin AS jenisKelamin, 
                              tanggal_lahir, tanggal_lahir AS tanggalLahir, 
                              foto_url, foto_url AS fotoUrl, 
                              status FROM siswa`;
            const params = [];
            if (filterKelas && filterKelas !== 'Semua' && filterKelas !== 'ALL') {
                sql += ' WHERE kelas = ?';
                params.push(filterKelas);
            }
            sql += ' ORDER BY kelas ASC, nama ASC';

            const [rows] = await db.query(sql, params);
            const localMap = getLocalPhotoMap();
            const mapped = rows.map(r => {
                const finalPhoto = resolvePhoto(r.nisn, r.foto_url, localMap);
                return {
                    ...r,
                    foto_url: finalPhoto,
                    fotoUrl: finalPhoto
                };
            });
            return { success: true, data: mapped };
        } catch (err) {
            return { success: false, message: 'Gagal memuat data siswa: ' + err.message };
        }
    },

    /**
     * Ambil 1 Siswa Berdasarkan NISN
     */
    async getSiswaByNisn(nisn) {
        try {
            const cleanNisn = String(nisn || '').replace(/['"`]/g, '').trim();
            const [rows] = await db.query(`
                SELECT nisn, nama, kelas, 
                       jenis_kelamin, jenis_kelamin AS jenisKelamin, 
                       tanggal_lahir, tanggal_lahir AS tanggalLahir, 
                       foto_url, foto_url AS fotoUrl, 
                       status FROM siswa WHERE nisn = ? LIMIT 1
            `, [cleanNisn]);
            if (rows.length === 0) return { success: false, message: 'Siswa tidak ditemukan.' };
            const localMap = getLocalPhotoMap();
            const s = rows[0];
            const finalPhoto = resolvePhoto(s.nisn, s.foto_url, localMap);
            s.foto_url = finalPhoto;
            s.fotoUrl = finalPhoto;
            return { success: true, data: s };
        } catch (err) {
            return { success: false, message: err.message };
        }
    },

    /**
     * Tambah Siswa Baru
     */
    async addSiswa(token, data) {
        try {
            if (!data) return { success: false, message: 'Data tidak lengkap.' };
            const cleanNisn = String(data.nisn || '').replace(/['"`]/g, '').trim();
            const cleanNama = String(data.nama || '').trim();
            const cleanKelas = String(data.kelas || '').trim();

            if (!cleanNisn || !cleanNama || !cleanKelas) {
                return { success: false, message: 'NISN, Nama, dan Kelas wajib diisi.' };
            }

            // Pastikan master kelas ada
            await db.query('INSERT IGNORE INTO kelas (nama_kelas) VALUES (?)', [cleanKelas]);

            const passHash = (data.newManualPassword && String(data.newManualPassword).trim() !== '')
                ? hashPassword(String(data.newManualPassword).trim())
                : null;

            await db.query(
                `INSERT INTO siswa (nisn, nama, kelas, jenis_kelamin, tanggal_lahir, foto_url, password)
                 VALUES (?, ?, ?, ?, ?, ?, ?)`,
                [cleanNisn, cleanNama, cleanKelas, data.jenisKelamin || 'L', data.tanggalLahir || null, data.fotoUrl || data.foto_url || '', passHash]
            );

            return { success: true, message: 'Siswa berhasil ditambahkan!' };
        } catch (err) {
            return { success: false, message: 'Gagal menambahkan siswa: ' + err.message };
        }
    },

    /**
     * Update Siswa
     */
    async updateSiswa(token, oldNisn, data) {
        try {
            if (!oldNisn || !data) return { success: false, message: 'Data tidak lengkap.' };
            const cleanOldNisn = String(oldNisn || '').replace(/['"`]/g, '').trim();
            const cleanNisn = String(data.nisn || cleanOldNisn).replace(/['"`]/g, '').trim();
            const cleanNama = String(data.nama || '').trim();
            const cleanKelas = String(data.kelas || '').trim();

            let sql = `UPDATE siswa SET nisn = ?, nama = ?, kelas = ?, jenis_kelamin = ?, tanggal_lahir = ?`;
            const params = [cleanNisn, cleanNama, cleanKelas, data.jenisKelamin || 'L', data.tanggalLahir || null];
            if (data.fotoUrl !== undefined || data.foto_url !== undefined) {
                sql += `, foto_url = ?`;
                params.push(data.fotoUrl || data.foto_url || null);
            }
            if (data.newManualPassword && String(data.newManualPassword).trim() !== '') {
                sql += `, password = ?`;
                params.push(hashPassword(String(data.newManualPassword).trim()));
            }
            sql += ` WHERE nisn = ?`;
            params.push(cleanOldNisn);

            await db.query(sql, params);

            if (data.newManualPassword && String(data.newManualPassword).trim() !== '') {
                await db.query(
                    'DELETE FROM sessions WHERE user_id = ? OR TRIM(LEADING "0" FROM user_id) = TRIM(LEADING "0" FROM ?)',
                    [cleanOldNisn, cleanOldNisn]
                );
            }

            return { success: true, message: 'Data siswa berhasil diperbarui!' };
        } catch (err) {
            return { success: false, message: 'Gagal update siswa: ' + err.message };
        }
    },

    /**
     * Reset / Kosongkan Password Siswa Tunggal
     */
    async resetSiswaPassword(token, nisn) {
        try {
            const cleanNisn = String(nisn || '').replace(/['"`]/g, '').trim();
            if (!cleanNisn) return { success: false, message: 'NISN tidak valid.' };
            await db.query('UPDATE siswa SET password = NULL WHERE nisn = ?', [cleanNisn]);
            await db.query(
                'DELETE FROM sessions WHERE user_id = ? OR TRIM(LEADING "0" FROM user_id) = TRIM(LEADING "0" FROM ?)',
                [cleanNisn, cleanNisn]
            );
            return { success: true, message: `Password siswa NISN ${cleanNisn} berhasil dikosongkan/direset.` };
        } catch (err) {
            return { success: false, message: 'Gagal reset password: ' + err.message };
        }
    },

    /**
     * Hapus Sesi Login Siswa (Unblock Single Device Lock tanpa ubah password)
     */
    async clearSiswaSession(token, nisn) {
        try {
            const cleanNisn = String(nisn || '').replace(/['"`]/g, '').trim();
            if (!cleanNisn) return { success: false, message: 'NISN tidak valid.' };
            const [res] = await db.query(
                'DELETE FROM sessions WHERE user_id = ? OR TRIM(LEADING "0" FROM user_id) = TRIM(LEADING "0" FROM ?)',
                [cleanNisn, cleanNisn]
            );
            return {
                success: true,
                message: `Sesi login perangkat untuk siswa NISN ${cleanNisn} berhasil dihapus (${res.affectedRows} sesi dibersihkan). Siswa dapat langsung login ulang.`
            };
        } catch (err) {
            return { success: false, message: 'Gagal menghapus sesi login: ' + err.message };
        }
    },

    /**
     * Reset / Kosongkan Password Siswa Massal (Per Kelas atau Semua Kelas)
     */
    async resetSiswaPasswordBulk(token, filterKelas) {
        try {
            let sql = 'UPDATE siswa SET password = NULL';
            const params = [];
            const isAll = !filterKelas || filterKelas === 'Semua' || filterKelas === 'ALL' || filterKelas === '';
            if (!isAll) {
                sql += ' WHERE kelas = ?';
                params.push(filterKelas);
            }
            const [res] = await db.query(sql, params);

            if (!isAll) {
                await db.query('DELETE FROM sessions WHERE role = "siswa" AND kelas = ?', [filterKelas]);
            } else {
                await db.query('DELETE FROM sessions WHERE role = "siswa"');
            }

            const targetText = isAll ? 'seluruh siswa' : `siswa kelas ${filterKelas}`;
            return { success: true, message: `Password untuk ${res.affectedRows} ${targetText} berhasil dikosongkan/direset.` };
        } catch (err) {
            return { success: false, message: 'Gagal reset password massal: ' + err.message };
        }
    },

    /**
     * Reset / Kosongkan Foto Siswa (per kelas atau semua)
     */
    async resetFotoKelas(token, kelas) {
        try {
            const uploadDir = path.join(__dirname, '..', '..', 'public', 'uploads', 'foto_siswa');
            let sql = 'SELECT nisn, foto_url FROM siswa';
            const params = [];
            const isAll = !kelas || kelas === 'Semua' || kelas === 'ALL';
            if (!isAll) {
                sql += ' WHERE kelas = ?';
                params.push(kelas);
            }
            const [rows] = await db.query(sql, params);

            // Hapus berkas fisik di server hosting
            rows.forEach(r => {
                if (r.foto_url && r.foto_url.includes('/uploads/foto_siswa/')) {
                    const fileName = path.basename(r.foto_url);
                    const filePath = path.join(uploadDir, fileName);
                    if (fs.existsSync(filePath)) {
                        try { fs.unlinkSync(filePath); } catch (e) { }
                    }
                }
            });

            // Set foto_url menjadi NULL di database
            let updateSql = 'UPDATE siswa SET foto_url = NULL';
            const updateParams = [];
            if (!isAll) {
                updateSql += ' WHERE kelas = ?';
                updateParams.push(kelas);
            }
            await db.query(updateSql, updateParams);

            return { success: true, message: `Foto siswa untuk kelas ${kelas || 'semua'} berhasil dikosongkan.` };
        } catch (err) {
            console.error('resetFotoKelas error:', err);
            return { success: false, message: 'Gagal reset foto: ' + err.message };
        }
    },

    /**
     * Hapus Siswa
     */
    async deleteSiswa(token, nisn) {
        try {
            const [cur] = await db.query('SELECT foto_url FROM siswa WHERE nisn = ?', [nisn]);
            if (cur && cur[0] && cur[0].foto_url && cur[0].foto_url.includes('/uploads/foto_siswa/')) {
                const uploadDir = path.join(__dirname, '..', '..', 'public', 'uploads', 'foto_siswa');
                const filePath = path.join(uploadDir, path.basename(cur[0].foto_url));
                if (fs.existsSync(filePath)) {
                    try { fs.unlinkSync(filePath); } catch (e) { }
                }
            }
            await db.query('DELETE FROM siswa WHERE nisn = ?', [nisn]);
            return { success: true, message: 'Siswa berhasil dihapus.' };
        } catch (err) {
            return { success: false, message: 'Gagal menghapus siswa: ' + err.message };
        }
    },

    /**
     * Ambil Daftar Kelas (Array String untuk dropdown)
     */
    async getKelasList() {
        try {
            const [rows] = await db.query('SELECT DISTINCT nama_kelas FROM kelas ORDER BY nama_kelas ASC');
            const data = rows.map(r => r.nama_kelas);
            return { success: true, data };
        } catch (err) {
            return { success: true, data: [] };
        }
    },

    async getDaftarKelas() {
        return await siswaController.getKelasList();
    },

    /**
     * Ambil Master Kelas untuk Manajemen Kelas (Object dengan rowIndex & nama)
     */
    async getKelasMaster() {
        try {
            const [rows] = await db.query('SELECT id, nama_kelas FROM kelas ORDER BY nama_kelas ASC');
            const data = rows.map(r => ({
                rowIndex: r.id,
                nama: r.nama_kelas
            }));
            return { success: true, data };
        } catch (err) {
            console.error('getKelasMaster error:', err);
            return { success: false, message: 'Gagal memuat master kelas: ' + err.message };
        }
    },

    /**
     * Tambah Kelas Baru
     */
    async addKelas(namaKelas) {
        try {
            namaKelas = String(namaKelas || '').trim();
            if (!namaKelas) return { success: false, message: 'Nama kelas tidak boleh kosong.' };

            const [existing] = await db.query('SELECT id FROM kelas WHERE LOWER(nama_kelas) = LOWER(?)', [namaKelas]);
            if (existing.length > 0) {
                return { success: false, message: `Kelas "${namaKelas}" sudah ada.` };
            }

            await db.query('INSERT INTO kelas (nama_kelas) VALUES (?)', [namaKelas]);
            return { success: true, message: `Kelas "${namaKelas}" berhasil ditambahkan.` };
        } catch (err) {
            return { success: false, message: 'Gagal menambah kelas: ' + err.message };
        }
    },

    /**
     * Update Nama Kelas
     */
    async updateKelas(id, namaBaru) {
        try {
            namaBaru = String(namaBaru || '').trim();
            if (!namaBaru) return { success: false, message: 'Nama kelas tidak boleh kosong.' };

            const [cur] = await db.query('SELECT id, nama_kelas FROM kelas WHERE id = ?', [id]);
            if (cur.length === 0) return { success: false, message: 'Kelas tidak ditemukan.' };
            const namaLama = cur[0].nama_kelas;

            const [existing] = await db.query('SELECT id FROM kelas WHERE LOWER(nama_kelas) = LOWER(?) AND id != ?', [namaBaru, id]);
            if (existing.length > 0) {
                return { success: false, message: `Kelas "${namaBaru}" sudah ada.` };
            }

            await db.query('UPDATE kelas SET nama_kelas = ? WHERE id = ?', [namaBaru, id]);
            // Sinkronkan juga pada tabel siswa jika ada
            await db.query('UPDATE siswa SET kelas = ? WHERE kelas = ?', [namaBaru, namaLama]);

            return { success: true, message: `Kelas berhasil diubah dari "${namaLama}" ke "${namaBaru}".` };
        } catch (err) {
            return { success: false, message: 'Gagal mengupdate kelas: ' + err.message };
        }
    },

    /**
     * Hapus Kelas
     */
    async deleteKelas(id, namaKelas) {
        try {
            // Cek apakah masih digunakan siswa
            const [siswaCount] = await db.query('SELECT COUNT(*) as cnt FROM siswa WHERE kelas = ?', [namaKelas]);
            if (siswaCount && siswaCount[0] && siswaCount[0].cnt > 0) {
                return {
                    success: false,
                    message: `Kelas "${namaKelas}" masih digunakan oleh ${siswaCount[0].cnt} siswa. Pindahkan atau hapus siswa terlebih dahulu.`
                };
            }

            await db.query('DELETE FROM kelas WHERE id = ?', [id]);
            return { success: true, message: `Kelas "${namaKelas}" berhasil dihapus.` };
        } catch (err) {
            return { success: false, message: 'Gagal menghapus kelas: ' + err.message };
        }
    },

    /**
     * Ambil Siswa per Kelas untuk List View / Daftar Hadir
     */
    async getSiswaByKelas(kelasTarget) {
        try {
            let sql = 'SELECT nama, nisn, kelas FROM siswa';
            const params = [];
            const returnAll = !kelasTarget || String(kelasTarget).trim() === '' || String(kelasTarget).trim().toUpperCase() === 'SEMUA';
            if (!returnAll) {
                sql += ' WHERE kelas = ?';
                params.push(kelasTarget);
            }
            sql += ' ORDER BY kelas ASC, nama ASC';
            const [rows] = await db.query(sql, params);
            return rows;
        } catch (err) {
            console.error('getSiswaByKelas error:', err);
            return [];
        }
    },

    /**
     * Upload Foto Siswa Tunggal
     */
    async uploadFotoSiswa(token, base64Data, mimeType, nisn) {
        try {
            if (!base64Data || !nisn) {
                return { success: false, message: 'Data foto atau NISN tidak lengkap.' };
            }

            const cleanNisn = String(nisn).replace(/[^a-zA-Z0-9]/g, '');
            const ext = (mimeType && mimeType.includes('png')) ? 'png' : 'jpg';
            const fileName = `${cleanNisn}.${ext}`;
            const uploadDir = path.join(__dirname, '..', '..', 'public', 'uploads', 'foto_siswa');

            try {
                if (!fs.existsSync(uploadDir)) {
                    fs.mkdirSync(uploadDir, { recursive: true });
                }
            } catch (errDir) {
                console.warn('mkdir uploadDir warning:', errDir.message);
            }

            // Hapus file lama dengan NISN sama (berbagai ekstensi) agar ter-overwrite bersih
            ['.jpg', '.jpeg', '.png', '.webp'].forEach(oExt => {
                const oldFile = path.join(uploadDir, `${cleanNisn}${oExt}`);
                if (fs.existsSync(oldFile)) {
                    try { fs.unlinkSync(oldFile); } catch (_) { }
                }
            });

            const buffer = Buffer.from(base64Data, 'base64');
            const filePath = path.join(uploadDir, fileName);
            fs.writeFileSync(filePath, buffer);

            const publicUrl = `/uploads/foto_siswa/${fileName}`;
            await db.query('UPDATE siswa SET foto_url = ? WHERE nisn = ?', [publicUrl, cleanNisn]);

            return { success: true, url: publicUrl, fileId: fileName, message: 'Foto berhasil disimpan dan diperbarui.' };
        } catch (err) {
            console.error('uploadFotoSiswa error:', err);
            return { success: false, message: 'Upload foto gagal: ' + err.message };
        }
    },

    /**
     * Upload Foto Siswa Bulk (Per Kelas)
     */
    async uploadFotoSiswaBulk(token, kelas, items) {
        try {
            if (!items || !items.length) {
                return { success: false, message: 'Tidak ada foto yang dikirim.' };
            }

            const uploadDir = path.join(__dirname, '..', '..', 'public', 'uploads', 'foto_siswa');
            try {
                if (!fs.existsSync(uploadDir)) {
                    fs.mkdirSync(uploadDir, { recursive: true });
                }
            } catch (errDir) {
                console.warn('mkdir uploadDir warning:', errDir.message);
            }

            const expected = String(kelas || '').trim();
            const [allStudents] = await db.query('SELECT nisn, kelas FROM siswa');
            const studentMap = {};
            allStudents.forEach(s => {
                studentMap[String(s.nisn).trim()] = s.kelas;
            });

            const matched = [];
            const wrongClass = [];
            const unmatchedNisn = [];
            const failedFiles = [];

            for (const item of items) {
                try {
                    const rawNisn = String(item.nisn || '').trim();
                    if (!rawNisn) {
                        failedFiles.push('(nama file tidak berisi NISN)');
                        continue;
                    }

                    const cleanNisn = rawNisn.replace(/[^a-zA-Z0-9]/g, '');
                    const ext = (item.mimeType && item.mimeType.includes('png')) ? 'png' : 'jpg';
                    const fileName = `${cleanNisn}.${ext}`;
                    const filePath = path.join(uploadDir, fileName);

                    // Hapus file lama jika ada agar overwrite bersih
                    ['.jpg', '.jpeg', '.png', '.webp'].forEach(oExt => {
                        const oldFile = path.join(uploadDir, `${cleanNisn}${oExt}`);
                        if (fs.existsSync(oldFile)) {
                            try { fs.unlinkSync(oldFile); } catch (_) { }
                        }
                    });

                    const buffer = Buffer.from(item.base64, 'base64');
                    fs.writeFileSync(filePath, buffer);

                    const publicUrl = `/uploads/foto_siswa/${fileName}`;

                    if (studentMap[cleanNisn] !== undefined) {
                        const studentClass = String(studentMap[cleanNisn] || '').trim();
                        if (!expected || expected === 'Semua' || expected === 'ALL' || studentClass.toLowerCase() === expected.toLowerCase()) {
                            await db.query('UPDATE siswa SET foto_url = ? WHERE nisn = ?', [publicUrl, cleanNisn]);
                            matched.push(cleanNisn);
                        } else {
                            wrongClass.push({ nisn: cleanNisn, kelasAsli: studentClass });
                        }
                    } else {
                        unmatchedNisn.push(cleanNisn);
                    }
                } catch (e) {
                    failedFiles.push(item.nisn || 'unknown');
                }
            }

            return {
                success: true,
                matched: matched.length,
                wrongClass: wrongClass,
                unmatchedNisn: unmatchedNisn,
                failedFiles: failedFiles
            };
        } catch (err) {
            console.error('uploadFotoSiswaBulk error:', err);
            return { success: false, message: 'Gagal upload foto bulk: ' + err.message };
        }
    },

    /**
     * Sinkronkan Foto dari Folder uploads/foto_siswa/ di server cPanel ke Database MySQL
     */
    async syncFotoFromFolder(token, kelas) {
        try {
            const uploadDir = path.join(__dirname, '..', '..', 'public', 'uploads', 'foto_siswa');
            if (!fs.existsSync(uploadDir)) {
                return { success: false, message: 'Folder uploads/foto_siswa tidak ditemukan di server.' };
            }

            const files = fs.readdirSync(uploadDir);
            const validExts = ['.jpg', '.jpeg', '.png', '.webp'];
            const photoFiles = files.filter(f => validExts.includes(path.extname(f).toLowerCase()));

            if (photoFiles.length === 0) {
                return {
                    success: true,
                    totalFiles: 0,
                    matched: 0,
                    wrongClass: [],
                    unmatchedNisn: [],
                    message: 'Tidak ada file foto siswa di folder server uploads/foto_siswa/.'
                };
            }

            const expected = String(kelas || '').trim();
            const [allStudents] = await db.query('SELECT nisn, nama, kelas FROM siswa');
            const studentMap = new Map();
            allStudents.forEach(s => {
                const rawNisn = String(s.nisn || '').trim();
                const cleanNisn = rawNisn.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
                studentMap.set(cleanNisn, s);
                const noZero = cleanNisn.replace(/^0+/, '');
                if (noZero) studentMap.set(noZero, s);
            });

            const matched = [];
            const wrongClass = [];
            const unmatchedNisn = [];

            for (const file of photoFiles) {
                const ext = path.extname(file);
                const baseName = path.basename(file, ext).trim();
                const cleanKey = baseName.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
                const noZero = cleanKey.replace(/^0+/, '');

                const student = studentMap.get(cleanKey) || studentMap.get(noZero);

                if (student) {
                    const studentClass = String(student.kelas || '').trim();
                    const isTargetClass = !expected || expected === 'Semua' || expected === 'ALL' || studentClass.toLowerCase() === expected.toLowerCase();

                    if (isTargetClass) {
                        const publicUrl = `/uploads/foto_siswa/${file}`;
                        await db.query('UPDATE siswa SET foto_url = ? WHERE nisn = ?', [publicUrl, student.nisn]);
                        matched.push(student.nisn);
                    } else {
                        wrongClass.push({ nisn: student.nisn, kelasAsli: studentClass });
                    }
                } else {
                    unmatchedNisn.push(file);
                }
            }

            return {
                success: true,
                totalFiles: photoFiles.length,
                matched: matched.length,
                wrongClass: wrongClass,
                unmatchedNisn: unmatchedNisn
            };
        } catch (err) {
            console.error('syncFotoFromFolder error:', err);
            return { success: false, message: 'Gagal menyinkronkan foto dari folder cPanel: ' + err.message };
        }
    },

    /**
     * Simpan / Registrasi Biometric Face Descriptor Siswa (128-float vector)
     */
    async saveFaceDescriptor(token, nisn, descriptorJson) {
        try {
            if (!token) return { success: false, message: 'Akses tidak diizinkan' };
            const cleanNisn = String(nisn || '').trim();
            if (!cleanNisn) return { success: false, message: 'NISN tidak valid' };

            let descriptorStr = '';
            if (typeof descriptorJson === 'string') {
                descriptorStr = descriptorJson.trim();
            } else if (Array.isArray(descriptorJson)) {
                descriptorStr = JSON.stringify(descriptorJson);
            } else {
                return { success: false, message: 'Format descriptor tidak valid' };
            }

            await db.query(
                'UPDATE siswa SET face_descriptor = ? WHERE nisn = ? OR TRIM(LEADING "0" FROM nisn) = TRIM(LEADING "0" FROM ?)',
                [descriptorStr, cleanNisn, cleanNisn]
            );

            return {
                success: true,
                message: 'Biometrik wajah berhasil didaftarkan!',
                nisn: cleanNisn
            };
        } catch (err) {
            console.error('saveFaceDescriptor error:', err);
            return { success: false, message: 'Gagal menyimpan wajah: ' + err.message };
        }
    },

    /**
     * Ambil Biometric Face Descriptor Siswa
     */
    async getFaceDescriptor(nisn) {
        try {
            const cleanNisn = String(nisn || '').trim();
            if (!cleanNisn) return { success: false, message: 'NISN tidak valid' };

            const [rows] = await db.query(
                'SELECT nisn, nama, foto_url, face_descriptor FROM siswa WHERE nisn = ? OR TRIM(LEADING "0" FROM nisn) = TRIM(LEADING "0" FROM ?) LIMIT 1',
                [cleanNisn, cleanNisn]
            );

            if (rows.length === 0) return { success: false, message: 'Siswa tidak ditemukan' };

            let desc = null;
            if (rows[0].face_descriptor) {
                try {
                    desc = JSON.parse(rows[0].face_descriptor);
                } catch (e) {
                    desc = null;
                }
            }

            return {
                success: true,
                nisn: rows[0].nisn,
                nama: rows[0].nama,
                fotoUrl: rows[0].foto_url,
                hasDescriptor: !!desc,
                faceDescriptor: desc
            };
        } catch (err) {
            console.error('getFaceDescriptor error:', err);
            return { success: false, message: err.message };
        }
    }
};

siswaController.resolvePhoto = resolvePhoto;
siswaController.getLocalPhotoMap = getLocalPhotoMap;

module.exports = siswaController;
