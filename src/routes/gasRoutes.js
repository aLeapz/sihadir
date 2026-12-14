const express = require('express');
const router = express.Router();

const authController = require('../controllers/authController');
const absensiController = require('../controllers/absensiController');
const siswaController = require('../controllers/siswaController');
const guruController = require('../controllers/guruController');
const notifikasiController = require('../controllers/notifikasiController');

// Peta seluruh fungsi GAS ke method controller
const handlers = {
    // Auth & Session
    login: (args) => authController.login(...args),
    verifySiswaLogin: (args) => authController.verifySiswaLogin(...args),
    checkSiswaNisn: (args) => authController.checkSiswaNisn(...args),
    setSiswaPassword: (args) => authController.setSiswaPassword(...args),
    checkGuruNip: (args) => authController.checkGuruNip(...args),
    validateServerSession: (args) => authController.validateServerSession(...args),
    logoutSession: (args) => authController.logoutSession(...args),
    cleanupExpiredSessions: (args) => authController.cleanupExpiredSessions(...args),
    getTicketCounts: (args) => authController.getTicketCounts(...args),
    getPasswordResetTickets: (args) => authController.getPasswordResetTickets(...args),
    approvePasswordResetTicket: (args) => authController.approvePasswordResetTicket(...args),
    deletePasswordResetTickets: (args) => authController.deletePasswordResetTickets(...args),
    getFeedbackTickets: (args) => authController.getFeedbackTickets(...args),
    deleteFeedbackTickets: (args) => authController.deleteFeedbackTickets(...args),
    updateFeedbackStatus: (args) => authController.updateFeedbackStatus(...args),
    requestResetPasswordTicket: (args) => authController.requestResetPasswordTicket(...args),
    requestGuruPasswordTicket: (args) => authController.requestGuruPasswordTicket(...args),
    getMyFeedbackHistory: (args) => authController.getMyFeedbackHistory(...args),
    submitFeedback: (args) => authController.submitFeedback(...args),

    // Absensi & Scan
    scanAbsensi: (args) => absensiController.scanAbsensi(...args),
    batchScanAbsensi: (args) => absensiController.batchScanAbsensi(...args),
    submitAbsenMandiri: (args) => absensiController.submitAbsenMandiri(...args),
    getStudentTodayStatus: (args) => absensiController.getStudentTodayStatus(...args),
    getAbsensiToday: (args) => absensiController.getAbsensiToday(...args),
    getLeaderboardWakel: (args) => absensiController.getLeaderboardWakel(...args),
    getSchoolLocationConfig: (args) => absensiController.getSchoolLocationConfig(...args),
    getModeAbsen: (args) => absensiController.getModeAbsen(...args),
    setModeAbsen: (args) => absensiController.setModeAbsen(...args),
    getAppConfig: (args) => absensiController.getAppConfig(...args),
    saveAppConfig: (args) => absensiController.saveAppConfig(...args),
    uploadSchoolLogo: (args) => absensiController.uploadSchoolLogo(...args),
    resetSchoolLogo: (args) => absensiController.resetSchoolLogo(...args),
    getMonitoringRealtime: (args) => absensiController.getMonitoringRealtime(...args),
    getHariLibur: (args) => absensiController.getHariLibur(...args),
    getRiwayatScanOsis: (args) => absensiController.getRiwayatScanOsis(...args),
    getAbsensiList: (args) => absensiController.getAbsensiList(...args),
    getDaftarHadirByKelasAndTanggal: (args) => absensiController.getDaftarHadirByKelasAndTanggal(...args),
    getDaftarHadirDetailByKelasAndTanggal: (args) => absensiController.getDaftarHadirDetailByKelasAndTanggal(...args),
    submitDaftarHadirGuru: (args) => absensiController.submitDaftarHadirGuru(...args),
    setFlagKehadiran: (args) => absensiController.setFlagKehadiran(...args),
    tandaiAnomaliAlpa: (args) => absensiController.tandaiAnomaliAlpa(...args),
    submitPulangGuru: (args) => absensiController.submitPulangGuru(...args),
    submitPulangSatu: (args) => absensiController.submitPulangSatu(...args),
    updateAbsensiStatus: (args) => absensiController.updateAbsensiStatus(...args),
    getWaTemplate: (args) => absensiController.getWaTemplate(...args),
    saveWaTemplate: (args) => absensiController.saveWaTemplate(...args),

    // Export Excel & Rekap Bulanan
    getMonthlyReportData: (args) => absensiController.getMonthlyReportData(...args),
    generateExcel: (args) => absensiController.generateExcel(...args),
    saveExportFileToDrive: (args) => absensiController.saveExportFileToDrive(...args),
    startChunkedUpload: (args) => absensiController.startChunkedUpload(...args),
    uploadFileChunk: (args) => absensiController.uploadFileChunk(...args),
    finishChunkedUpload: (args) => absensiController.finishChunkedUpload(...args),

    // Siswa & Kelas
    getSiswaList: (args) => siswaController.getSiswaList(...args),
    getSiswaByNisn: (args) => siswaController.getSiswaByNisn(...args),
    getSiswaByKelas: (args) => siswaController.getSiswaByKelas(...args),
    addSiswa: (args) => siswaController.addSiswa(...args),
    updateSiswa: (args) => siswaController.updateSiswa(...args),
    deleteSiswa: (args) => siswaController.deleteSiswa(...args),
    getKelasList: (args) => siswaController.getKelasList(...args),
    getDaftarKelas: (args) => siswaController.getDaftarKelas(...args),
    getKelasMaster: (args) => siswaController.getKelasMaster(...args),
    addKelas: (args) => siswaController.addKelas(...args),
    updateKelas: (args) => siswaController.updateKelas(...args),
    deleteKelas: (args) => siswaController.deleteKelas(...args),
    uploadFotoSiswa: (args) => siswaController.uploadFotoSiswa(...args),
    uploadFotoSiswaBulk: (args) => siswaController.uploadFotoSiswaBulk(...args),
    syncFotoFromFolder: (args) => siswaController.syncFotoFromFolder(...args),
    resetFotoKelas: (args) => siswaController.resetFotoKelas(...args),
    resetSiswaPassword: (args) => siswaController.resetSiswaPassword(...args),
    resetSiswaPasswordBulk: (args) => siswaController.resetSiswaPasswordBulk(...args),
    clearSiswaSession: (args) => siswaController.clearSiswaSession(...args),
    saveFaceDescriptor: (args) => siswaController.saveFaceDescriptor(...args),
    getFaceDescriptor: (args) => siswaController.getFaceDescriptor(...args),

    // Guru
    getGuruList: (args) => guruController.getGuruList(...args),
    addGuru: (args) => guruController.addGuru(...args),
    updateGuru: (args) => guruController.updateGuru(...args),
    deleteGuru: (args) => guruController.deleteGuru(...args),
    resetGuruPassword: (args) => guruController.resetGuruPassword(...args),
    resetGuruPasswordBulk: (args) => guruController.resetGuruPasswordBulk(...args),
    clearGuruSession: (args) => guruController.clearGuruSession(...args),

    // Notifikasi & Kirim Pesan
    sendNotifikasi: (args) => notifikasiController.sendNotifikasi(...args),
    getNotifikasiSiswa: (args) => notifikasiController.getNotifikasiSiswa(...args),
    markNotifikasiDibaca: (args) => notifikasiController.markNotifikasiDibaca(...args),
    getNotifikasiTerkirim: (args) => notifikasiController.getNotifikasiTerkirim(...args),
    deleteNotifikasi: (args) => notifikasiController.deleteNotifikasi(...args),
    getPembacaNotif: (args) => notifikasiController.getPembacaNotif(...args),

    // Deployment URL Mock
    getDeploymentUrl: () => '/'
};

// Dispatcher dinamis
router.post('/:functionName', async (req, res) => {
    const fnName = req.params.functionName;
    const args = req.body && Array.isArray(req.body.args) ? req.body.args : [];

    if (typeof handlers[fnName] === 'function') {
        try {
            const result = await handlers[fnName](args);
            return res.json(result !== undefined ? result : { success: true });
        } catch (err) {
            console.error(`Error saat menjalankan ${fnName}:`, err);
            return res.status(500).json({ success: false, message: err.message });
        }
    }

    console.warn(`[GAS Bridge] Fungsi '${fnName}' belum diimplementasikan di controller.`);
    return res.status(404).json({
        success: false,
        message: `Fungsi backend '${fnName}' sedang dalam proses migrasi.`
    });
});

module.exports = router;
