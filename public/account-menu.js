function setAccountMenuName(name) {
    const displayName = String(name || 'Usuario').trim() || 'Usuario';
    const initial = Array.from(displayName)[0];

    document.querySelectorAll('[data-account-name]').forEach(element => {
        element.textContent = displayName;
    });
    document.querySelectorAll('[data-account-initial]').forEach(element => {
        element.textContent = initial ? initial.toLocaleUpperCase() : '?';
    });
}

setAccountMenuName(localStorage.getItem('displayName') || localStorage.getItem('username'));

document.querySelectorAll('.app-account-menu').forEach(menu => {
    menu.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || !menu.open) return;
        menu.open = false;
        menu.querySelector('summary').focus();
    });
});

document.addEventListener('click', event => {
    document.querySelectorAll('.app-account-menu[open]').forEach(menu => {
        if (!menu.contains(event.target)) menu.open = false;
    });
});

const logoutButton = document.getElementById('logoutBtn');
if (logoutButton) {
    logoutButton.addEventListener('click', () => {
        localStorage.clear();
        window.location.href = '/login.html';
    });
}
