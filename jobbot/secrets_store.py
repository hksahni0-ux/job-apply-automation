"""Users' API keys and OAuth tokens, encrypted for user_secrets.

AES-256-GCM with a random 96-bit nonce per value; the user id and the secret's
kind are bound as associated data, so a ciphertext copied to another row or
user doesn't decrypt. The master key (JOBBOT_MASTER_KEY, base64 of 32 bytes)
lives outside the database: a GitHub Actions secret and the web app's
environment. key_version lets the key be rotated (JOBBOT_MASTER_KEY_<n> for
older versions).

    python3 -m jobbot.secrets_store new-key        # print a fresh master key
"""
import base64
import os
import sys

KEY_VERSION = 1


def _key(version=KEY_VERSION):
    raw = os.environ.get("JOBBOT_MASTER_KEY" if version == KEY_VERSION else f"JOBBOT_MASTER_KEY_{version}")
    if not raw:
        return None
    key = base64.b64decode(raw)
    if len(key) != 32:
        raise ValueError("JOBBOT_MASTER_KEY must be base64 of 32 bytes")
    return key


def encrypt(user_id, kind, plaintext):
    """(ciphertext, nonce, key_version) for a user_secrets row."""
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    key = _key()
    if not key:
        raise RuntimeError("JOBBOT_MASTER_KEY is not set")
    nonce = os.urandom(12)
    ct = AESGCM(key).encrypt(nonce, plaintext.encode(), f"{user_id}:{kind}".encode())
    return ct, nonce, KEY_VERSION


def decrypt(user_id, kind, ciphertext, nonce, version):
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    key = _key(version)
    if not key:
        return None
    return AESGCM(key).decrypt(nonce, ciphertext, f"{user_id}:{kind}".encode()).decode()


def decrypt_all(user_id, secrets):
    """{kind: plaintext} from pg.user_bundle's {kind: (ciphertext, nonce, version)};
    kinds that can't be decrypted (no key here, wrong key, tampered row) are left out."""
    out = {}
    for kind, (ct, nonce, version) in secrets.items():
        try:
            val = decrypt(user_id, kind, ct, nonce, version)
        except Exception:  # noqa: BLE001
            val = None
        if val:
            out[kind] = val
    return out


def store(conn, user_id, kind, plaintext):
    """Encrypt and save one secret for a user (web app / admin use)."""
    ct, nonce, version = encrypt(user_id, kind, plaintext)
    conn.execute("INSERT INTO public.user_secrets (user_id, kind, ciphertext, nonce, key_version) VALUES (?,?,?,?,?) "
                 "ON CONFLICT (user_id, kind) DO UPDATE SET ciphertext=excluded.ciphertext, nonce=excluded.nonce, "
                 "key_version=excluded.key_version, updated_at=now()", (str(user_id), kind, ct, nonce, version))
    conn.commit()


if __name__ == "__main__":
    if sys.argv[1:] == ["new-key"]:
        print(base64.b64encode(os.urandom(32)).decode())
    else:
        print(__doc__)
