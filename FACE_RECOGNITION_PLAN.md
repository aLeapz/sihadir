# 📌 FACE RECOGNITION & HYBRID ATTENDANCE IMPLEMENTATION PLAN
**SIHADIR** - *Smart Integrated Hybrid Attendance & Digital Identity Recognition*

---

## 1. Ringkasan Fitur & Konsep Arsitektur

Fitur ini mengintegrasikan **GPS Geofencing** dan **Biometric Face Recognition (face-api.js)** pada modul **Absensi Mandiri Siswa**. 

### 💡 Konsep Inti (1 : 1 Face Verification)
* Siswa melakukan absensi dari akun mereka sendiri (NISN sudah diketahui).
* Sistem **tidak membandingkan wajah dengan ribuan siswa lain (1:N)**, melainkan melakukan **verifikasi 1 : 1**:
  * Mengambil `face_descriptor` (vektor 128-float) milik siswa dari database.
  * Membandingkannya dengan wajah yang ditangkap live oleh webcam melalui **Euclidean Distance**.
  * Waktu kalkulasi pencocokan: **< 1 milidetik** (Ultra-cepat & hemat resource).

---

## 2. Alur Kerja Sistem (End-to-End Workflow)

```mermaid
flowchart TD
    A[Siswa Klik 'Absen Masuk' / 'Absen Pulang'] --> B[Ambil Koordinat Geolocation Browser]
    B --> C{Cek Radius Geofencing\nJarak <= Batas Sekolah?}
    C -- Tidak (Di Luar) --> D[❌ Ditolak!\nAlert: 'Anda berada di luar radius sekolah']
    C -- Ya (Valid) --> E[Buka Modal Pop-up Kamera]
    E --> F{Mode Presensi?}
    F -- Masuk --> G[Theme Hijau Emerald 🟢]
    F -- Pulang --> H[Theme Orange Amber 🟠]
    G --> I[Load Model face-api.js & Ambil Descriptor Siswa]
    H --> I
    I --> J[Kamera Mendeteksi Wajah Real-time]
    J --> K{Euclidean Distance < 0.5?\nWajah Cocok?}
    K -- Tidak / Belum --> J
    K -- Ya (Match!) --> L[✅ Beep Audio & Animasi Sukses]
    L --> M[Kirim Data Presensi ke Backend Node.js]
    M --> N[Simpan Log ke Database MySQL & Tutup Modal]
```

---

## 3. Skema Basis Data (Database Schema)

Tabel `siswa` diperbarui untuk menyimpan titik fitur wajah (*face descriptor*):

```sql
-- Tambah kolom face_descriptor pada tabel siswa
ALTER TABLE `siswa` 
ADD COLUMN `face_descriptor` LONGTEXT DEFAULT NULL 
AFTER `foto_url`;
```

* **Format Data:** String JSON array berisi 128 bilangan desimal, contoh:
  ```json
  [-0.12435, 0.08921, 0.23104, -0.05432, ..., 0.11029]
  ```

---

## 4. Pipeline Registrasi & Ekstraksi Wajah (Pre-processing)

Agar data wajah siap digunakan saat presensi, dibuat pipeline ekstraksi otomatis:

1. **Upload Foto Siswa:**
   * Format: `.jpg`, `.jpeg`, `.png`.
   * Kompresi otomatis (resolusi ideal ~500x500px, 70-80% quality) untuk menghemat storage dan mempercepat pembacaan AI.
2. **Ekstraksi Landmark & Descriptor (Node.js Script / Browser Admin):**
   * Menggunakan model `tinyFaceDetector` + `faceLandmark68TinyNet` + `faceRecognitionNet`.
   * Ekstraksi:
     ```javascript
     const detection = await faceapi.detectSingleFace(imageElement, new faceapi.TinyFaceDetectorOptions())
                                    .withFaceLandmarks(true)
                                    .withFaceDescriptor();
     if (detection) {
         const descriptorArray = Array.from(detection.descriptor);
         // Simpan ke database siswa.face_descriptor
     }
     ```

---

## 5. Spesifikasi UI/UX Pop-up Kamera (Mirroring QR Scanner)

Tampilan pop-up kamera dirancang identik dengan UX Scanner QR, adaptif berdasarkan mode:

### 🎨 Desain & Tema Visual

| Elemen UI | Mode Absen Masuk 🟢 | Mode Absen Pulang 🟠 |
| :--- | :--- | :--- |
| **Accent Color** | Emerald Green (`#10b981` / `border-emerald-500`) | Warm Orange (`#f97316` / `border-orange-500`) |
| **Header Badge** | `[ 🟢 ABSENSI MASUK ]` | `[ 🟠 ABSENSI PULANG ]` |
| **Target Frame** | Viewfinder kotak/oval hijau dengan sudut menyala (*glowing corner borders*) | Viewfinder kotak/oval oranye dengan sudut menyala |
| **Scanner Laser** | Garis animasi scan vertikal warna hijau neon | Garis animasi scan vertikal warna oranye neon |
| **Status Box** | "Mencari wajah siswa..." ➔ "Wajah Terverifikasi!" | "Mencari wajah siswa..." ➔ "Wajah Terverifikasi!" |

### 🧩 Komponen Modal Pop-up
1. **Camera Container:** Rasio 4:3 atau 1:1 dengan `object-cover` dan mirror flip (`scale-x(-1)`).
2. **Canvas Overlay:** Menggambar bounding box dinamis saat wajah terdeteksi.
3. **Info Strip Bawah:** Menampilkan nama siswa yang login, akurasi/persentase kemiripan, dan jarak GPS saat ini.
4. **Tombol Batal / Tutup:** Mematikan stream kamera webcam seketika (`stream.getTracks().forEach(t => t.stop())`).

---

## 6. Algoritma Pencocokan & Ambang Batas (Threshold)

Pencocokan dilakukan menggunakan rumus **Euclidean Distance**:
$$\text{Distance} = \sqrt{\sum_{i=1}^{128} (A_i - B_i)^2}$$

* **Distance < 0.45:** Sangat Mirip / Identik (Pasti siswa bersangkutan).
* **0.45 <= Distance <= 0.55:** Kemiripan Cukup (Ambang batas rekomendasi / Valid).
* **Distance > 0.55:** Berbeda / Wajah Orang Lain (Ditolak).

---

## 7. Rencana Pembagian Tugas Kelompok (Git Modules)

Agar kontribusi Git di GitHub terlihat merata dan terlacak jelas:

| Anggota | Branch Git | Ruang Lingkup Pengerjaan |
| :--- | :--- | :--- |
| **Anggota 1** | `feature/db-face-descriptor` | Migrasi schema database, endpoint REST API simpan & ambil descriptor wajah. |
| **Anggota 2** | `feature/face-model-loader` | Download & hosting aset bobot model `face-api.js` (tiny models), helper load model di client. |
| **Anggota 3** | `feature/photo-descriptor-generator` | Skrip batch import foto siswa + auto extract descriptor JSON ke database. |
| **Anggota 4** | `feature/camera-popup-ui` | Desain modal kamera pop-up tema Hijau (Masuk) & Oranye (Pulang) + Geolocation trigger. |
| **Anggota 5** | `feature/face-verification-logic` | Loop deteksi webcam, kalkulasi Euclidean distance, audio notification & submit presensi. |

---

## 8. Milestone Pelaksanaan (Timeline)

* **Hari 1:** Setup branch Git, migrasi kolom database, dan penyiapan file bobot model AI.
* **Hari 2:** Pembuatan script konversi foto siswa ke 128-point descriptor.
* **Hari 3:** Pembuatan komponen Modal UI Pop-up Kamera (tema Hijau & Oranye).
* **Hari 4:** Integrasi Geolocation + Face Detection loop + verifikasi presensi.
* **Hari 5:** Testing skenario (jarak jauh, wajah orang lain, kondisi gelap, wajah asli) & pembuatan Pull Request (PR).

