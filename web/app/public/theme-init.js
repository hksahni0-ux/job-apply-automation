// Applies the saved colour theme before the page paints (no flash of the wrong theme).
try { const t = localStorage.getItem('jb-theme'); if (t === 'warm') document.documentElement.classList.add('warm'); else if (t === 'dark' || ((!t || t === 'system') && matchMedia('(prefers-color-scheme: dark)').matches)) document.documentElement.classList.add('dark'); } catch (e) {}
