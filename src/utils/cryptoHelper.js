const crypto = require('crypto');

/**
 * Menghasilkan hash SHA-256 untuk password (identik 100% dengan GAS hashPassword)
 */
function hashPassword(str) {
    if (!str) return '';
    const clean = String(str).trim();
    return crypto.createHash('sha256').update(clean, 'utf8').digest('hex');
}

/**
 * Memverifikasi kecocokan password (Mendukung Hash SHA-256 dan Plaintext Akun Lama)
 */
function verifyPasswordMatch(inputPass, storedPass) {
    if (!storedPass || !inputPass) return false;
    const cleanInput = String(inputPass).trim();
    const cleanStored = String(storedPass).trim().replace(/^'/, '');

    // 1. Cek jika tersimpan dalam format hash SHA-256 (64 karakter hex)
    if (/^[a-f0-9]{64}$/i.test(cleanStored)) {
        return hashPassword(cleanInput).toLowerCase() === cleanStored.toLowerCase();
    }

    // 2. Cek jika tersimpan dalam format plaintext
    return cleanInput === cleanStored;
}

/**
 * Generate random hex token untuk sesi
 */
function generateSessionToken() {
    return crypto.randomBytes(32).toString('hex');
}

module.exports = {
    hashPassword,
    verifyPasswordMatch,
    generateSessionToken
};
