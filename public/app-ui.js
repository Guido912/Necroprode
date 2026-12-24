(() => {
    const page = document.body;

    function addMobileNavigation() {
        const primaryNav = document.querySelector('[data-primary-nav]');
        const navContainer = primaryNav?.closest('.app-nav .container');
        if (!primaryNav || !navContainer || navContainer.querySelector('.app-mobile-menu')) return;

        const menu = document.createElement('details');
        menu.className = 'app-mobile-menu';
        const summary = document.createElement('summary');
        summary.textContent = 'Menú';
        summary.setAttribute('aria-label', 'Abrir navegación principal');
        const panel = document.createElement('div');
        panel.className = 'app-mobile-menu-panel';

        Array.from(primaryNav.children).forEach(item => {
            const copy = item.cloneNode(true);
            copy.removeAttribute('id');
            copy.classList.remove('hidden');
            copy.querySelectorAll('[id]').forEach(element => element.removeAttribute('id'));
            panel.appendChild(copy);
        });

        menu.append(summary, panel);
        navContainer.appendChild(menu);
        menu.addEventListener('click', event => {
            if (event.target.closest('a, [data-open-rules]')) menu.open = false;
        });
        menu.addEventListener('keydown', event => {
            if (event.key !== 'Escape' || !menu.open) return;
            menu.open = false;
            summary.focus();
        });
    }

    function createRulesDialog() {
        if (document.getElementById('gameRulesDialog')) return;
        const dialog = document.createElement('dialog');
        dialog.id = 'gameRulesDialog';
        dialog.className = 'app-dialog';
        dialog.setAttribute('aria-labelledby', 'gameRulesTitle');
        dialog.innerHTML = `
            <div class="app-dialog-inner">
                <div class="app-dialog-header">
                    <div>
                        <p class="app-eyebrow">NECROPRODE</p>
                        <h2 id="gameRulesTitle" class="text-2xl font-bold text-white">Reglas de juego</h2>
                    </div>
                    <button type="button" class="app-dialog-close" data-close-rules aria-label="Cerrar reglas">×</button>
                </div>
                <div class="mt-6 space-y-6">
                    <section aria-labelledby="rulesCalendarTitle">
                        <h3 id="rulesCalendarTitle" class="mb-3 text-lg font-semibold text-white">Temporada · hora de Argentina (ART, UTC−3)</h3>
                        <div class="rules-timeline">
                            <div class="rules-step">
                                <p class="app-eyebrow">1–20 ene</p>
                                <p class="font-semibold text-white">Edición de Mi Lista</p>
                                <p class="mt-2 text-sm text-gray-300">Podés cargar y editar tus 10 personas y elegir un Capitán hasta las 23:59:59 ART del 20 de enero.</p>
                            </div>
                            <div class="rules-step">
                                <p class="app-eyebrow">21 ene–31 dic</p>
                                <p class="font-semibold text-white">Período que puntúa</p>
                                <p class="mt-2 text-sm text-gray-300">Solo cuentan fallecimientos posteriores al cierre de la lista y ocurridos hasta el 31 de diciembre de esa temporada.</p>
                            </div>
                        </div>
                    </section>
                    <section aria-labelledby="rulesPointsTitle">
                        <h3 id="rulesPointsTitle" class="mb-3 text-lg font-semibold text-white">Puntos por edad al fallecer</h3>
                        <div class="space-y-2">
                            <div class="rules-tier"><span>Hasta 20 años</span><strong class="text-primary">100 pts</strong></div>
                            <div class="rules-tier"><span>21–40 años</span><strong class="text-primary">70 pts</strong></div>
                            <div class="rules-tier"><span>41–60 años</span><strong class="text-primary">40 pts</strong></div>
                            <div class="rules-tier"><span>61–80 años</span><strong class="text-primary">20 pts</strong></div>
                            <div class="rules-tier"><span>Más de 80 años</span><strong class="text-primary">10 pts</strong></div>
                        </div>
                    </section>
                    <section class="rounded-xl border border-secondary/40 bg-secondary/10 p-4" aria-labelledby="rulesCaptainTitle">
                        <h3 id="rulesCaptainTitle" class="font-bold text-secondary">Capitán · x2</h3>
                        <p class="mt-1 text-sm text-gray-200">Una persona de tus 10 elegidas es Capitán. Si su fallecimiento puntúa, duplica sus puntos. La elección queda congelada junto con la lista al cierre.</p>
                    </section>
                    <section aria-labelledby="rulesTiebreakTitle">
                        <h3 id="rulesTiebreakTitle" class="mb-2 text-lg font-semibold text-white">Desempates, en este orden</h3>
                        <ol class="list-decimal space-y-2 pl-5 text-sm text-gray-200">
                            <li>Mayor puntaje total, con el Capitán x2 incluido.</li>
                            <li>Mayor cantidad de aciertos.</li>
                            <li>Menor edad exacta promedio entre los aciertos.</li>
                            <li>Confirmación válida de la lista más temprana (ART).</li>
                        </ol>
                    </section>
                    <section aria-labelledby="rulesSessionsTitle">
                        <h3 id="rulesSessionsTitle" class="mb-3 text-lg font-semibold text-white">Modos de partida</h3>
                        <div class="grid gap-3 sm:grid-cols-2">
                            <article class="rounded-xl border border-gray-700 bg-black/20 p-4">
                                <h4 class="font-semibold text-primary">Espejo de Mi Lista</h4>
                                <p class="mt-2 text-sm text-gray-300">Usa tus 10 personas y Capitán globales. Cierra el 20/01 a las 23:59:59 ART.</p>
                            </article>
                            <article class="rounded-xl border border-gray-700 bg-black/20 p-4">
                                <h4 class="font-semibold text-primary">Lista propia</h4>
                                <p class="mt-2 text-sm text-gray-300">Cada participante arma una lista y elige un Capitán para esa sala. El cierre lo define su administrador.</p>
                            </article>
                        </div>
                    </section>
                </div>
            </div>`;
        page.appendChild(dialog);
        dialog.querySelector('[data-close-rules]').addEventListener('click', () => dialog.close());
        dialog.addEventListener('click', event => {
            if (event.target === dialog) dialog.close();
        });
    }

    function createConfirmDialog() {
        const dialog = document.createElement('dialog');
        dialog.id = 'appConfirmDialog';
        dialog.className = 'app-dialog';
        dialog.setAttribute('aria-labelledby', 'appConfirmTitle');
        dialog.innerHTML = `
            <div class="app-dialog-inner">
                <div class="app-dialog-header">
                    <div>
                        <p class="app-eyebrow">Confirmación</p>
                        <h2 id="appConfirmTitle" class="text-xl font-bold text-white"></h2>
                    </div>
                    <button type="button" class="app-dialog-close" data-confirm-dismiss aria-label="Cerrar">×</button>
                </div>
                <p data-confirm-message class="mt-4 text-sm leading-6 text-gray-300"></p>
                <div class="mt-6 flex flex-wrap justify-end gap-3">
                    <button type="button" class="app-button-secondary" data-confirm-cancel></button>
                    <button type="button" class="bg-red-800 px-4 py-2 font-bold text-white hover:bg-red-700" data-confirm-accept></button>
                </div>
            </div>`;
        page.appendChild(dialog);
        return dialog;
    }

    function createToastRegion() {
        let region = document.getElementById('appToastRegion');
        if (region) return region;
        region = document.createElement('div');
        region.id = 'appToastRegion';
        region.className = 'app-toast-region';
        region.setAttribute('aria-live', 'polite');
        region.setAttribute('aria-relevant', 'additions');
        page.appendChild(region);
        return region;
    }

    addMobileNavigation();
    createRulesDialog();
    const confirmDialog = createConfirmDialog();
    const toastRegion = createToastRegion();

    window.appToast = (message, tone = 'success') => {
        const toast = document.createElement('div');
        toast.className = 'app-toast';
        toast.dataset.tone = tone === 'error' ? 'error' : 'success';
        toast.setAttribute('role', tone === 'error' ? 'alert' : 'status');
        toast.textContent = String(message || '');
        toastRegion.appendChild(toast);
        window.setTimeout(() => toast.remove(), 5000);
    };

    let confirmResolver = null;
    confirmDialog.querySelectorAll('[data-confirm-cancel], [data-confirm-dismiss]').forEach(button => {
        button.addEventListener('click', () => confirmDialog.close('cancel'));
    });
    confirmDialog.querySelector('[data-confirm-accept]').addEventListener('click', () => {
        confirmDialog.close('confirm');
    });
    confirmDialog.addEventListener('close', () => {
        if (!confirmResolver) return;
        const resolve = confirmResolver;
        confirmResolver = null;
        resolve(confirmDialog.returnValue === 'confirm');
    });
    confirmDialog.addEventListener('click', event => {
        if (event.target === confirmDialog) confirmDialog.close('cancel');
    });
    confirmDialog.addEventListener('cancel', event => {
        event.preventDefault();
        confirmDialog.close('cancel');
    });

    window.confirmAction = options => {
        const settings = options || {};
        if (confirmResolver) return Promise.reject(new Error('Ya hay una confirmación abierta.'));
        confirmDialog.querySelector('#appConfirmTitle').textContent = settings.title || '¿Querés continuar?';
        confirmDialog.querySelector('[data-confirm-message]').textContent = settings.message || '';
        confirmDialog.querySelector('.app-button-secondary[data-confirm-cancel]').textContent = settings.cancelLabel || 'Cancelar';
        const acceptButton = confirmDialog.querySelector('[data-confirm-accept]');
        acceptButton.textContent = settings.confirmLabel || 'Confirmar';
        acceptButton.className = settings.danger
            ? 'bg-red-800 px-4 py-2 font-bold text-white hover:bg-red-700'
            : 'bg-primary px-4 py-2 font-bold text-dark hover:bg-purple-400';
        return new Promise(resolve => {
            confirmResolver = resolve;
            confirmDialog.showModal();
        });
    };

    document.addEventListener('click', event => {
        const trigger = event.target.closest('[data-open-rules]');
        if (trigger) {
            event.preventDefault();
            document.getElementById('gameRulesDialog').showModal();
        }
        document.querySelectorAll('.app-mobile-menu[open]').forEach(menu => {
            if (!menu.contains(event.target)) menu.open = false;
        });
    });

    const rulesDialog = document.getElementById('gameRulesDialog');
    rulesDialog.addEventListener('click', event => {
        if (event.target === rulesDialog) rulesDialog.close();
    });
    rulesDialog.addEventListener('cancel', event => {
        event.preventDefault();
        rulesDialog.close();
    });
    document.addEventListener('keydown', event => {
        if (event.key !== 'Escape') return;
        const openDialog = Array.from(document.querySelectorAll('dialog[open]')).pop();
        if (!openDialog) return;
        event.preventDefault();
        openDialog === confirmDialog ? openDialog.close('cancel') : openDialog.close();
    }, true);

    window.setSeasonStatus = (message, state = 'open') => {
        document.querySelectorAll('[data-season-status]').forEach(element => {
            element.dataset.state = state;
            element.textContent = message;
        });
    };

    function formatDate(dateString) {
        const [year, month, day] = String(dateString).slice(0, 10).split('-');
        return `${day}/${month}/${year}`;
    }

    function getRemaining(milliseconds) {
        const seconds = Math.max(0, Math.floor(milliseconds / 1000));
        const days = Math.floor(seconds / 86400);
        const hours = Math.floor((seconds % 86400) / 3600);
        const minutes = Math.floor((seconds % 3600) / 60);
        return `${days}d ${String(hours).padStart(2, '0')}h ${String(minutes).padStart(2, '0')}m`;
    }

    async function loadSeasonStatus() {
        const elements = document.querySelectorAll('[data-season-status]');
        const token = localStorage.getItem('token');
        if (!elements.length || !token) return;

        try {
            const response = await fetch('/api/list/deadline', {
                headers: { Authorization: `Bearer ${token}` }
            });
            const data = await response.json();
            if (!response.ok) throw new Error(data.message || 'No se pudo cargar el estado de la temporada.');

            if (data.canEdit) {
                const endAt = Date.parse(data.deadline);
                const closeDate = formatDate(data.deadlineDate);
                const update = () => {
                    const remaining = endAt - Date.now();
                    window.setSeasonStatus(
                        `Abierta · cierra ${closeDate} 23:59 ART · ${getRemaining(remaining)}`,
                        'open'
                    );
                };
                update();
                window.setInterval(update, 15000);
            } else {
                const opensAt = Date.parse(data.opensAt);
                if (Number.isFinite(opensAt) && Date.now() < opensAt) {
                    window.setSeasonStatus(`Cerrada · próxima apertura 01/01/${data.seasonYear} ART`, 'closed');
                } else {
                    window.setSeasonStatus(`En juego · listas bloqueadas · puntúa hasta 31/12/${data.seasonYear} ART`, 'closed');
                }
            }
        } catch (error) {
            console.error('Error cargando el estado de temporada:', error);
            window.setSeasonStatus('No se pudo cargar el estado de la temporada', 'closed');
        }
    }

    loadSeasonStatus();
})();
