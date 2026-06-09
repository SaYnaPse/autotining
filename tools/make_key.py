import base64
import os

# Fernet-compatible key: 32 random bytes encoded as URL-safe base64.
# This version uses only the Python standard library, so it works before dependencies are installed.
print(base64.urlsafe_b64encode(os.urandom(32)).decode())
