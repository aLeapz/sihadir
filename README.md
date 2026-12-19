# SIHADIR — Smart Integrated Hybrid Attendance & Digital Identity Recognition

![Logo SIHADIR](public/assets/logo-sihadir.png)

**SIHADIR** adalah aplikasi web presensi hibrida multifaktor yang dirancang untuk lingkungan institusi pendidikan. Aplikasi ini menggabungkan dua jalur presensi terpadu berbasis penjadwalan otomatis (*time-window scheduling*):

1. **Mode Mandiri Siswa (Kedatangan Awal):**  
   Terbuka sebelum petugas gerbang berjaga. Siswa melakukan presensi dari smartphone masing-masing dengan validasi ganda:
   * **Real-Time GPS Geofencing:** Pengecekan koordinat terhadap radius perimeter institusi ($\leq 150$ meter) menggunakan rumus *Haversine* dan peta interaktif *Leaflet.js*.
   * **Biometric Face Recognition 1:1:** Pencocokan vektor wajah 128-titik (*Euclidean Distance* $< 0.52$) menggunakan `face-api.js` (*TensorFlow.js WebGL*) yang berjalan langsung di peramban (*client-side edge computing*) dengan model pra-latih lokal (`/public/models/`).
2. **Mode Gerbang Terjadwal (Jam Piket OSIS):**  
   Pada jam sibuk kedatangan, presensi menggunakan pemindaian kartu QR siswa berkecepatan tinggi ($< 1.5$ detik) secara *in-page* (*dual-engine* `jsQR` & `BarcodeDetector API`) dengan umpan balik suara *beep* dan animasi kartu adaptif.
3. **Siap Mitra (*White-Label Partner-Ready*):**  
   * **Kustomisasi Nama & Logo Sekolah:** Admin dapat mengubah nama instansi dan mengunggah logo sekolah sendiri melalui menu Konfigurasi tanpa menyentuh kode, dengan atribusi platform **`by SIHADIR`** yang terkunci aman.
   * **Saklar Validasi Biometrik:** Admin dapat mengaktifkan atau menonaktifkan kewajiban verifikasi wajah saat absen mandiri secara fleksibel.
   * **Single-Device Login Guard:** Akun Siswa dan Petugas OSIS terkunci pada 1 perangkat aktif untuk mencegah manipulasi titip absen.

---

## Tim Pengembang (Kelompok 6 — Kelas IF703 — S1 PJJ Informatika)
**Universitas Siber Asia — Proyek Perancangan & Pengembangan TIK (PPPTIK)**

1. **Muhammad Alif Rido** (`230401010006`) — *Project Lead, Core Architecture & Backend Database*
2. **M Fahrur Rohman** (`230401010306`) — *QR Code Scanner Engineer*
3. **Muhammad Gigin Febriano** (`250401020009`) — *Geolocation & Geofencing Engineer*
4. **Hamidah Wulandari** (`250401020176`) — *AI Biometric Engineer*
5. **Budi Septian** (`230401010111`) — *Frontend UI/UX & Rekapitulasi*

---

## Teknologi Utama
* **Backend:** Node.js (v20+), Express.js RESTful API, MySQL / MariaDB (InnoDB)
* **Frontend:** HTML5, Tailwind CSS, FontAwesome 6, SweetAlert2, Chart.js
* **AI & Pemindaian:** `face-api.js` (TinyFaceDetector, 68-Point Landmark, FaceRecognitionNet), `jsQR`, Native `BarcodeDetector`
* **Geolokasi & Laporan:** Browser Geolocation API, `Leaflet.js`, `ExcelJS` / `SheetJS`, `jsPDF`

---

## Panduan Instalasi & Menjalankan Secara Lokal

### 1. Prasyarat
* Node.js v18 / v20+
* MySQL / MariaDB (XAMPP / Laragon / MySQL Server)

### 2. Instalasi Dependensi
```bash
npm install
```

### 3. Konfigurasi Database
1. Buat database baru bernama `sihadir_db` di MySQL/phpMyAdmin.
2. Impor skema tabel dari berkas `database/schema.sql`.
3. Impor data sampel bersih (akun demo & kelas dummy) dari berkas `database/seeds_clean.sql`.

### 4. Konfigurasi Environment
Salin `.env.example` menjadi `.env`, lalu sesuaikan kredensial MySQL Anda:
```bash
cp .env.example .env
```

### 5. Jalankan Server
```bash
npm start
```
Buka peramban dan akses: `http://localhost:3000`

---

## Akun Demo Bawaan (`seeds_clean.sql`)

| Peran | Username / NISN | Password | Keterangan |
| :--- | :--- | :--- | :--- |
| **Administrator** | `admin` | `admin123` | Akses penuh sistem, master data, & konfigurasi |
| **Petugas OSIS** | `petugas` | `petugas123` | Akses khusus scanner QR gerbang |
| **Wali Kelas / Guru** | `guru` | `guru123` | Monitoring presensi kelas binaan (`XI-RPL`) & ekspor |
| **Siswa Demo 1** | `20260001` | `siswa123` | Presensi mandiri & riwayat pribadi |
| **Siswa Demo 2** | `20260002` | `siswa123` | Presensi mandiri & riwayat pribadi |
| **Siswa Demo 3** | `20260003` | `siswa123` | Presensi mandiri & riwayat pribadi |

---

## Lisensi & Privasi
* Menggunakan pustaka `face-api.js` berlisensi MIT dengan bobot model *self-hosted* tanpa API berbayar.
* Vektor biometrik wajah disimpan secara lokal di basis data internal dan tidak dikirim ke pihak ketiga mana pun.
