-- =======================================================
-- SKEMA BASIS DATA SIHADIR (SMART INTEGRATED HYBRID ATTENDANCE)
-- Engine: MySQL / MariaDB (InnoDB)
-- =======================================================

CREATE DATABASE IF NOT EXISTS `sihadir_db` DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE `sihadir_db`;

-- 1. TABEL MASTER KELAS
CREATE TABLE IF NOT EXISTS `kelas` (
  `id` INT AUTO_INCREMENT PRIMARY KEY,
  `nama_kelas` VARCHAR(50) NOT NULL UNIQUE,
  `tingkat` ENUM('X', 'XI', 'XII') DEFAULT 'X',
  `jurusan` VARCHAR(50) DEFAULT NULL,
  `created_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;

-- 2. TABEL PENGGUNA SISTEM (Admin, Guru, Petugas OSIS)
CREATE TABLE IF NOT EXISTS `users` (
  `id` INT AUTO_INCREMENT PRIMARY KEY,
  `username` VARCHAR(50) NOT NULL UNIQUE,
  `password` VARCHAR(255) NOT NULL,
  `nama_lengkap` VARCHAR(100) NOT NULL,
  `nip` VARCHAR(30) DEFAULT NULL,
  `role` ENUM('admin', 'guru', 'wakel', 'piket', 'osis', 'petugas') NOT NULL DEFAULT 'guru',
  `kelas_binaan` VARCHAR(50) DEFAULT NULL,
  `created_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_user_role (`role`),
  INDEX idx_user_nip (`nip`)
) ENGINE=InnoDB;

-- 3. TABEL SISWA
CREATE TABLE IF NOT EXISTS `siswa` (
  `nisn` VARCHAR(20) PRIMARY KEY,
  `nama` VARCHAR(120) NOT NULL,
  `kelas` VARCHAR(50) NOT NULL,
  `jenis_kelamin` ENUM('L', 'P') NOT NULL,
  `tanggal_lahir` DATE DEFAULT NULL,
  `password` VARCHAR(255) DEFAULT NULL,
  `foto_url` VARCHAR(255) DEFAULT NULL,
  `face_descriptor` LONGTEXT DEFAULT NULL,
  `status` ENUM('aktif', 'alumni', 'pindah', 'keluar') DEFAULT 'aktif',
  `created_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_siswa_kelas (`kelas`),
  INDEX idx_siswa_nama (`nama`),
  FOREIGN KEY (`kelas`) REFERENCES `kelas`(`nama_kelas`) ON UPDATE CASCADE
) ENGINE=InnoDB;

-- 4. TABEL PRESENSI HARIAN UTAMA
CREATE TABLE IF NOT EXISTS `absensi` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `tanggal` DATE NOT NULL,
  `nisn` VARCHAR(20) NOT NULL,
  `nama` VARCHAR(120) NOT NULL,
  `kelas` VARCHAR(50) NOT NULL,
  `status` ENUM('Hadir', 'Terlambat', 'Sakit', 'Izin', 'Alpa') NOT NULL DEFAULT 'Hadir',
  `jam_masuk` TIME DEFAULT NULL,
  `jam_pulang` TIME DEFAULT NULL,
  `metode_masuk` VARCHAR(50) DEFAULT 'Scan QR',
  `petugas_masuk` VARCHAR(100) DEFAULT NULL,
  `petugas_pulang` VARCHAR(100) DEFAULT NULL,
  `latitude` DECIMAL(10, 8) DEFAULT NULL,
  `longitude` DECIMAL(11, 8) DEFAULT NULL,
  `catatan` TEXT DEFAULT NULL,
  `flag_anomali` TINYINT(1) DEFAULT 0,
  UNIQUE KEY uq_presensi_harian (`tanggal`, `nisn`),
  INDEX idx_tgl_kelas (`tanggal`, `kelas`),
  INDEX idx_status (`status`),
  INDEX idx_absensi_nisn (`nisn`)
) ENGINE=InnoDB;

-- 5. TABEL ALUMNI (Siswa yang telah lulus)
CREATE TABLE IF NOT EXISTS `alumni` (
  `nisn` VARCHAR(20) PRIMARY KEY,
  `nama` VARCHAR(120) NOT NULL,
  `jenis_kelamin` ENUM('L', 'P') NOT NULL,
  `kelas_terakhir` VARCHAR(50) DEFAULT NULL,
  `tahun_lulus` INT DEFAULT NULL,
  `kontak` VARCHAR(50) DEFAULT NULL,
  `created_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_alumni_nama (`nama`)
) ENGINE=InnoDB;

-- 6. TABEL ABSENSI SHOLAT BERJAAH
CREATE TABLE IF NOT EXISTS `absensi_sholat` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `tanggal` DATE NOT NULL,
  `nisn` VARCHAR(20) NOT NULL,
  `nama` VARCHAR(120) NOT NULL,
  `kelas` VARCHAR(50) NOT NULL,
  `waktu_sholat` ENUM('Dhuhur', 'Ashar', 'Dhuha', 'Jumat') NOT NULL,
  `status` ENUM('Hadir', 'Tidak Hadir', 'Berhalangan') DEFAULT 'Hadir',
  `petugas` VARCHAR(100) DEFAULT NULL,
  `created_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_sholat_harian (`tanggal`, `nisn`, `waktu_sholat`),
  INDEX idx_sholat_kelas (`tanggal`, `kelas`, `waktu_sholat`),
  FOREIGN KEY (`nisn`) REFERENCES `siswa`(`nisn`) ON DELETE CASCADE
) ENGINE=InnoDB;

-- 6. TABEL SESI LOGIN
CREATE TABLE IF NOT EXISTS `sessions` (
  `token` VARCHAR(64) PRIMARY KEY,
  `user_id` VARCHAR(50) NOT NULL,
  `role` VARCHAR(20) NOT NULL,
  `nama` VARCHAR(100) NOT NULL,
  `kelas` VARCHAR(50) DEFAULT NULL,
  `expired_at` DATETIME NOT NULL,
  `created_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_session_exp (`expired_at`)
) ENGINE=InnoDB;

-- 7. TABEL TIKET RESET PASSWORD & FEEDBACK
CREATE TABLE IF NOT EXISTS `tickets_password` (
  `id` INT AUTO_INCREMENT PRIMARY KEY,
  `identifier` VARCHAR(50) NOT NULL,
  `role` VARCHAR(30) NOT NULL DEFAULT 'siswa',
  `nama` VARCHAR(100) NOT NULL,
  `detail_verifikasi` VARCHAR(100) DEFAULT NULL,
  `password_baru` VARCHAR(255) NOT NULL,
  `status` VARCHAR(30) NOT NULL DEFAULT 'pending',
  `created_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `tickets_feedback` (
  `id` INT AUTO_INCREMENT PRIMARY KEY,
  `user_id` VARCHAR(50) NOT NULL,
  `nama` VARCHAR(100) NOT NULL,
  `role` VARCHAR(30) NOT NULL DEFAULT 'siswa',
  `kategori` VARCHAR(50) NOT NULL,
  `pesan` TEXT NOT NULL,
  `status` VARCHAR(30) NOT NULL DEFAULT 'unread',
  `created_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;

-- 8. TABEL HARI LIBUR & KONFIGURASI
CREATE TABLE IF NOT EXISTS `hari_libur` (
  `tanggal` DATE PRIMARY KEY,
  `keterangan` VARCHAR(255) NOT NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `konfigurasi` (
  `kunci` VARCHAR(50) PRIMARY KEY,
  `nilai` TEXT NOT NULL,
  `keterangan` VARCHAR(255) DEFAULT NULL
) ENGINE=InnoDB;

-- 9. TABEL NOTIFIKASI & TEMPLATE WA
CREATE TABLE IF NOT EXISTS `notifikasi` (
  `id` VARCHAR(64) PRIMARY KEY,
  `tanggal` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `pengirim` VARCHAR(50) NOT NULL,
  `nama_pengirim` VARCHAR(100) DEFAULT NULL,
  `target_type` VARCHAR(20) NOT NULL DEFAULT 'semua',
  `target` VARCHAR(100) DEFAULT NULL,
  `judul` VARCHAR(255) NOT NULL,
  `pesan` TEXT NOT NULL,
  `dibaca_oleh` LONGTEXT DEFAULT NULL,
  `created_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_notif_target (`target_type`, `target`),
  INDEX idx_notif_tgl (`tanggal`),
  INDEX idx_notif_pengirim (`pengirim`)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `template_text` (
  `tipe` VARCHAR(50) PRIMARY KEY,
  `header` TEXT DEFAULT NULL,
  `footer` TEXT DEFAULT NULL,
  `updated_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB;

-- DATA KONFIGURASI AWAL SIHADIR
INSERT INTO `konfigurasi` (`kunci`, `nilai`, `keterangan`) VALUES
('jam_masuk_normal', '06:45:00', 'Batas jam masuk reguler'),
('toleransi_terlambat', '15', 'Toleransi keterlambatan (menit)'),
('school_lat', '-6.300000', 'Latitude Titik Pusat Institusi (Demo)'),
('school_lng', '106.800000', 'Longitude Titik Pusat Institusi (Demo)'),
('school_radius_meter', '150', 'Radius maksimal absen mandiri GPS (meter)'),
('mode_absen_aktif', 'masuk', 'Mode scan aktif (masuk / pulang)')
ON DUPLICATE KEY UPDATE `keterangan` = VALUES(`keterangan`);
