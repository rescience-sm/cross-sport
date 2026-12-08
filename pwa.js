(() => {
    if (!window.isSecureContext || !('serviceWorker' in navigator) || location.protocol === 'file:') return;

    const standalone = matchMedia('(display-mode: standalone)');
    const appleMobile = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
        (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    let installPrompt = null;
    let installed = false;
    let buttons = [];
    let dialog, instructions, installNow;

    function updateButtons() {
        for (const button of buttons) {
            button.hidden = installed || standalone.matches || navigator.standalone === true;
        }
    }

    function updateHelp() {
        if (!dialog?.open) return;
        installNow.hidden = !installPrompt;
        instructions.textContent = installPrompt
            ? 'Potvrdi instalaciju u prozoru preglednika.'
            : appleMobile
                ? 'U Safariju otvori Dijeli, odaberi Dodaj na početni zaslon i potvrdi.'
                : 'Kad preglednik ponudi izravnu instalaciju, ovdje će se pojaviti gumb. Za instalaciju odmah otvori izbornik ⋮ i odaberi Dodaj na početni zaslon ili Instaliraj aplikaciju.';
    }

    async function install() {
        if (!installPrompt) {
            if (!dialog.open) dialog.showModal();
            updateHelp();
            return;
        }

        const prompt = installPrompt;
        installPrompt = null;
        if (dialog.open) dialog.close();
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
        updateHelp();
    });
    window.addEventListener('appinstalled', () => {
        installPrompt = null;
        installed = true;
        if (dialog?.open) dialog.close();
        updateButtons();
    });
    standalone.addEventListener('change', updateButtons);
    document.addEventListener('DOMContentLoaded', () => {
        buttons = [...document.querySelectorAll('[data-install-app]')];
        dialog = document.getElementById('pwa-install-help');
        instructions = document.getElementById('pwa-install-instructions');
        installNow = document.getElementById('pwa-install-now');
        for (const button of [...buttons, installNow]) button.addEventListener('click', install);
        updateButtons();
    }, { once: true });

    navigator.serviceWorker.register('./sw.js').catch(error => {
        console.warn('CrossSport nije uspio uključiti stranicu za rad bez interneta.', error);
    });
})();

