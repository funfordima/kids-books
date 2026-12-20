import { Injectable } from "@nestjs/common";
import type {
  GoogleOAuthConfigKey,
  GoogleOAuthConfigSource
} from "./auth.interfaces";

export const AUTH_CONFIG_SOURCE = Symbol("AUTH_CONFIG_SOURCE");

@Injectable()
export class EnvironmentGoogleOAuthConfigSource
  implements GoogleOAuthConfigSource
{
  public getValue(key: GoogleOAuthConfigKey): string | undefined {
    return process.env[key];
  }
}

export function requireConfigValue(
  source: GoogleOAuthConfigSource,
  key: GoogleOAuthConfigKey
): string {
  const value = source.getValue(key)?.trim();

  if (!value) {
    throw new Error(`${key} is required for Google sign-in.`);
  }

  return value;
}
