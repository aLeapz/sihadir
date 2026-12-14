/**
 * dateHelper.js
 * Utilitas tanggal dan waktu berbasis zona Asia/Jakarta (WIB)
 */

function getJakartaDate() {
    const now = new Date();
    // Konversi ke waktu Jakarta (UTC+7)
    return new Date(now.toLocaleString('en-US', { timeZone: 'Asia/Jakarta' }));
}

function getTodayString() {
    const d = getJakartaDate();
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
}

function getNowTimeString() {
    const d = getJakartaDate();
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    const ss = String(d.getSeconds()).padStart(2, '0');
    return `${hh}:${mm}:${ss}`;
}

function normalizeDateStr(val) {
    if (!val) return '';
    if (val instanceof Date) {
        const y = val.getFullYear();
        const m = String(val.getMonth() + 1).padStart(2, '0');
        const d = String(val.getDate()).padStart(2, '0');
        return `${y}-${m}-${d}`;
    }
    const s = String(val).trim().split(/[T ]/)[0];
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    const parts = s.split(/[\/\-]/);
    if (parts.length === 3 && parts[2].length === 4) {
        const d = parts[0].padStart(2, '0');
        const m = parts[1].padStart(2, '0');
        const y = parts[2];
        return `${y}-${m}-${d}`;
    }
    return s;
}

module.exports = {
    getJakartaDate,
    getTodayString,
    getNowTimeString,
    normalizeDateStr
};
