const path = require('node:path');

function createDesktopTokenStore({ fs, getTokenPath, safeStorage }) {
  let inMemoryDesktopToken = null;

  function loadDesktopToken() {
    if (inMemoryDesktopToken) return inMemoryDesktopToken;
    try {
      if (!safeStorage || !safeStorage.isEncryptionAvailable()) return null;
      const encrypted = fs.readFileSync(getTokenPath());
      const decrypted = safeStorage.decryptString(encrypted);
      inMemoryDesktopToken = decrypted && decrypted.trim() ? decrypted.trim() : null;
      return inMemoryDesktopToken;
    } catch {
      return null;
    }
  }

  function saveDesktopToken(token) {
    const clean = typeof token === 'string' && token.trim() ? token.trim() : null;
    if (!clean) {
      clearDesktopToken();
      return false;
    }
    inMemoryDesktopToken = clean;
    try {
      if (safeStorage && safeStorage.isEncryptionAvailable()) {
        const tokenPath = getTokenPath();
        fs.mkdirSync(path.dirname(tokenPath), { recursive: true });
        fs.writeFileSync(tokenPath, safeStorage.encryptString(clean));
      }
    } catch {
      // Keep in-memory token if encrypted storage write fails; never write plaintext token.
    }
    return true;
  }

  function clearDesktopToken() {
    inMemoryDesktopToken = null;
    try {
      const tokenPath = getTokenPath();
      if (fs.existsSync(tokenPath)) fs.unlinkSync(tokenPath);
    } catch {
      // ignore cleanup failure
    }
  }

  return {
    loadDesktopToken,
    saveDesktopToken,
    clearDesktopToken,
  };
}

module.exports = { createDesktopTokenStore };
