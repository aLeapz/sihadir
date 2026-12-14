-- =======================================================
-- DATA SAMPEL BERSIH (DEMO SEEDS) — SIHADIR
-- Berisi data dummy anonim untuk keperluan pengujian & demo
-- =======================================================

USE `sihadir_db`;

-- 1. MASTER DATA KELAS DUMMY
INSERT INTO `kelas` (`nama_kelas`, `tingkat`, `jurusan`) VALUES
('X-SIJA', 'X', 'Sistem Informasi Jaringan & Aplikasi'),
('XI-RPL', 'XI', 'Rekayasa Perangkat Lunak'),
('XII-TKJ', 'XII', 'Teknik Komputer & Jaringan')
ON DUPLICATE KEY UPDATE `jurusan` = VALUES(`jurusan`);

-- 2. AKUN PENGGUNA DEMO (Password terenkripsi SHA-256)
-- Akun Demo:
--   Admin       : username 'admin'   | pass 'admin123'
--   Petugas OSIS: username 'petugas' | pass 'petugas123'
--   Guru/Wakel  : username 'guru'    | pass 'guru123'
INSERT INTO `users` (`username`, `password`, `nama_lengkap`, `nip`, `role`, `kelas_binaan`) VALUES
('admin', '240be518fabd2724ddb6f04eeb1da5967448d7e831c08c8fa822809f74c720a9', 'Administrator SIHADIR', '198001012010011001', 'admin', NULL),
('petugas', '2dad904f71aa0dcf6ea1addaa084a5865ffe448e4d3f900668e1cc7e7b6153d7', 'Petugas OSIS Gerbang', NULL, 'osis', NULL),
('guru', 'ae81343369944399b70de862dbe75536faa8e44c50ad0a312e380303173f4756', 'Wali Kelas Demo', '198505052015022002', 'wakel', 'XI-RPL')
ON DUPLICATE KEY UPDATE `nama_lengkap` = VALUES(`nama_lengkap`);

-- 3. DATA SISWA DEMO ANONIM (Password default semua siswa demo: 'siswa123')
INSERT INTO `siswa` (`nisn`, `nama`, `kelas`, `jenis_kelamin`, `tanggal_lahir`, `password`, `status`) VALUES
('20260001', 'Siswa Demo Satu', 'X-SIJA', 'L', '2009-05-15', 'ca82d8a67832679fdc39c9156f087e31236b833ee7371eb3d6e081aeb90016c9', 'aktif'),
('20260002', 'Siswa Demo Dua', 'XI-RPL', 'P', '2008-08-20', 'ca82d8a67832679fdc39c9156f087e31236b833ee7371eb3d6e081aeb90016c9', 'aktif'),
('20260003', 'Siswa Demo Tiga', 'XII-TKJ', 'L', '2007-11-10', 'ca82d8a67832679fdc39c9156f087e31236b833ee7371eb3d6e081aeb90016c9', 'aktif')
ON DUPLICATE KEY UPDATE `nama` = VALUES(`nama`);

-- 4. PENGATURAN JADWAL & GEOFENCE DEMO DEFAULT
INSERT INTO `konfigurasi` (`kunci`, `nilai`, `keterangan`) VALUES
('geofence_mandiri', 'true', 'Aktifkan validasi radius GPS pada presensi mandiri'),
('geofence_scanner', 'false', 'Nonaktifkan radius GPS pada scanner gerbang'),
('biometric_face_mandiri', 'true', 'Aktifkan verifikasi wajah 1:1 pada presensi mandiri'),
('school_name', 'SIHADIR', 'Nama sekolah mitra atau instansi'),
('school_subbrand', 'by SIHADIR', 'Label sub-brand platform'),
('school_logo', '/assets/logo-sihadir.png', 'Path logo instansi aktif'),
('mandiri_masuk_buka', '04:30', 'Jam buka mode mandiri kedatangan awal'),
('mandiri_masuk_tutup', '07:30', 'Jam tutup mode mandiri sebelum jam piket'),
('mandiri_pulang_buka', '15:00', 'Jam buka presensi pulang mandiri'),
('mandiri_pulang_tutup', '18:00', 'Jam tutup presensi pulang mandiri')
ON DUPLICATE KEY UPDATE `nilai` = VALUES(`nilai`);
