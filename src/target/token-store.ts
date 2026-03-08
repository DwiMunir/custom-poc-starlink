type AccessRecord = {
  username: string;
  expiresAt: number;
};

type RefreshRecord = {
  username: string;
};

export class TargetTokenStore {
  private readonly users: Record<string, string>;
  private readonly accessTokens = new Map<string, AccessRecord>();
  private readonly refreshTokens = new Map<string, RefreshRecord>();

  constructor(users: Record<string, string>) {
    this.users = users;
  }

  validateUser(username: string, password: string): boolean {
    return this.users[username] === password;
  }

  issueTokens(username: string, expiresInSeconds: number, now: number) {
    const accessToken = crypto.randomUUID();
    const refreshToken = crypto.randomUUID();
    const expiresAt = now + expiresInSeconds * 1000;

    this.accessTokens.set(accessToken, { username, expiresAt });
    this.refreshTokens.set(refreshToken, { username });

    return {
      access_token: accessToken,
      refresh_token: refreshToken,
      expires_in: expiresInSeconds,
    };
  }

  refresh(refreshToken: string, expiresInSeconds: number, now: number) {
    const refreshRecord = this.refreshTokens.get(refreshToken);
    if (!refreshRecord) {
      return undefined;
    }

    const accessToken = crypto.randomUUID();
    const expiresAt = now + expiresInSeconds * 1000;
    this.accessTokens.set(accessToken, { username: refreshRecord.username, expiresAt });

    return {
      access_token: accessToken,
      expires_in: expiresInSeconds,
    };
  }

  resolveUser(accessToken: string, now: number): "expired" | string | undefined {
    const access = this.accessTokens.get(accessToken);
    if (!access) {
      return undefined;
    }

    if (now >= access.expiresAt) {
      this.accessTokens.delete(accessToken);
      return "expired";
    }

    return access.username;
  }
}
