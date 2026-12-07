"""Explicit Supabase user verification; never decode an unverified subject locally."""
from dataclasses import dataclass, field
from urllib.parse import urlsplit
from uuid import UUID
import httpx


class AuthFailure(Exception):
    def __init__(self, status: int):
        self.status = status
        super().__init__('User authentication unavailable' if status == 503 else 'Valid user token required')


@dataclass(frozen=True)
class SupabaseUserAuth:
    url: str
    publishable_key: str = field(repr=False)
    transport: httpx.AsyncBaseTransport | None = field(default=None, repr=False)

    def __post_init__(self):
        parsed = urlsplit(self.url)
        if (any(c.isspace() for c in self.url) or parsed.scheme != 'https' or not parsed.hostname or parsed.username or parsed.password
                or parsed.query or parsed.fragment or parsed.path not in ('', '/')):
            raise ValueError('Supabase project HTTPS origin required')
        # Use the public project key, never a service-role/secret key.
        if not self.publishable_key.startswith('sb_publishable_') or any(c.isspace() for c in self.publishable_key):
            raise ValueError('Supabase publishable key required (not a secret/service-role key)')

    async def verify(self, authorization: str | None) -> str:
        parts = (authorization or '').split()
        if (len(parts) != 2 or parts[0].lower() != 'bearer' or not parts[1].isascii()
                or len(parts[1]) > 8192 or len(parts[1].split('.')) != 3):
            raise AuthFailure(401)
        token = parts[1]
        try:
            async with httpx.AsyncClient(timeout=8, follow_redirects=False, trust_env=False, transport=self.transport) as client:
                response = await client.get(self.url.rstrip('/') + '/auth/v1/user',
                    headers={'apikey': self.publishable_key, 'Authorization': 'Bearer ' + token})
        except httpx.HTTPError:
            raise AuthFailure(503) from None
        if response.status_code in (401, 403):
            raise AuthFailure(401)
        if response.status_code != 200:
            raise AuthFailure(503)
        try:
            user = response.json()
            identifier = str(UUID(user['id']))
            if user.get('is_anonymous') is not False or user.get('role') != 'authenticated':
                raise AuthFailure(401)
        except (ValueError, TypeError, KeyError, AttributeError):
            raise AuthFailure(503) from None
        return 'supabase:' + identifier
