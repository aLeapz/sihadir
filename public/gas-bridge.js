/**
 * gas-bridge.js
 * Adapter transparan untuk mengemulasikan `google.script.run` di Node.js Express.
 * Memungkinkan pemanggilan berantai .withSuccessHandler().withFailureHandler().serverFunction()
 */

(function () {
    window.google = window.google || {};
    window.google.script = window.google.script || {};

    function createRunner() {
        let successCb = function () { };
        let failureCb = function (err) {
            console.warn('[GAS Bridge Error]', err && (err.message || err));
        };

        const runner = {
            withSuccessHandler: function (fn) {
                if (typeof fn === 'function') successCb = fn;
                return runnerProxy;
            },
            withFailureHandler: function (fn) {
                if (typeof fn === 'function') failureCb = fn;
                return runnerProxy;
            }
        };

        // Proxy pembungkus runner
        const runnerProxy = new Proxy(runner, {
            get: function (target, propKey) {
                // Jika method chaining (withSuccessHandler / withFailureHandler)
                if (propKey in target) {
                    return target[propKey];
                }

                // Jika pemanggilan fungsi server aktual (misal: login, checkSiswaNisn, scanAbsensi, dll.)
                return function (...args) {
                    fetch(`/api/gas/${propKey}`, {
                        method: 'POST',
                        headers: {
                            'Content-Type': 'application/json'
                        },
                        body: JSON.stringify({ args })
                    })
                    .then(async (response) => {
                        const contentType = response.headers.get('content-type');
                        let data;
                        if (contentType && contentType.includes('application/json')) {
                            data = await response.json();
                        } else {
                            const text = await response.text();
                            data = { success: response.ok, message: text };
                        }

                        if (!response.ok) {
                            failureCb(new Error(data.message || `Server error (${response.status})`));
                        } else {
                            successCb(data);
                        }
                    })
                    .catch((err) => {
                        failureCb(err);
                    });
                };
            }
        });

        return runnerProxy;
    }

    // Pasang getter dinamis untuk window.google.script.run
    Object.defineProperty(window.google.script, 'run', {
        get: function () {
            return createRunner();
        },
        configurable: true
    });

    console.log('%c[GAS-Bridge] Emulator google.script.run aktif terhubung ke Node.js Express', 'color: #10b981; font-weight: bold;');
})();
