(() => {
    if (!window.isSecureContext || !('serviceWorker' in navigator) || location.protocol === 'file:') return;

    const buttons = [...document.querySelectorAll('[data-install-app]')];
    const dialog = document.getElementById('pwa-install-help');
    const standalone = matchMedia('(display-mode: standalone)');
    const appleMobile = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
        (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    let installPrompt = null;
    let installed = false;

    function updateButtons() {
        for (const button of buttons) {
            button.hidden = installed || standalone.matches || navigator.standalone === true;
        }
    }

    async function install() {
        if (!installPrompt) {
            document.getElementById('pwa-install-instructions').textContent = appleMobile
                ? 'U Safariju otvori Dijeli, odaberi Dodaj na početni zaslon i potvrdi.'
                : 'U izborniku preglednika odaberi Instaliraj aplikaciju ili Dodaj na početni zaslon.';
            dialog.showModal();
            return;
        }

        const prompt = installPrompt;
        installPrompt = null;
        for (const button of buttons) button.disabled = true;
        try {
            const { outcome } = await prompt.prompt();
            if (outcome === 'accepted') installed = true;
        } catch (error) {
            console.warn('CrossSport se trenutačno ne može instalirati.', error);
        } finally {
            for (const button of buttons) button.disabled = false;
            updateButtons();
        }
    }

    window.addEventListener('beforeinstallprompt', event => {
        event.preventDefault();
        installPrompt = event;
    });
    window.addEventListener('appinstalled', () => {
        installPrompt = null;
        installed = true;
        updateButtons();
    });
    standalone.addEventListener('change', updateButtons);
    for (const button of buttons) button.addEventListener('click', install);
    updateButtons();

    navigator.serviceWorker.register('./sw.js').catch(error => {
        console.warn('CrossSport nije uspio uključiti stranicu za rad bez interneta.', error);
    });
})();

