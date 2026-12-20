import { Inject, Injectable } from "@nestjs/common";
import { PrismaService } from "../database/prisma.service";

export const AUTH_USER_REPOSITORY = Symbol("AUTH_USER_REPOSITORY");

export interface AuthUserRecord {
  readonly id: string;
  readonly email: string;
  readonly displayName: string | null;
  readonly googleSubject: string | null;
  readonly role: "GUARDIAN" | "ADMIN";
}

export interface GoogleUserData {
  readonly googleSubject: string;
  readonly email: string;
  readonly displayName?: string;
}

export interface AuthUserRepository {
  findByGoogleSubject(googleSubject: string): Promise<AuthUserRecord | null>;
  findByEmail(email: string): Promise<AuthUserRecord | null>;
  create(data: GoogleUserData): Promise<AuthUserRecord>;
  update(userId: string, data: GoogleUserData): Promise<AuthUserRecord>;
}

const select = {
  id: true,
  email: true,
  displayName: true,
  googleSubject: true,
  role: true
} as const;

@Injectable()
export class PrismaAuthUserRepository implements AuthUserRepository {
  public constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService
  ) {}

  public findByGoogleSubject(
    googleSubject: string
  ): Promise<AuthUserRecord | null> {
    return this.prisma.user.findUnique({ where: { googleSubject }, select });
  }

  public findByEmail(email: string): Promise<AuthUserRecord | null> {
    return this.prisma.user.findUnique({ where: { email }, select });
  }

  public create(data: GoogleUserData): Promise<AuthUserRecord> {
    return this.prisma.user.create({ data, select });
  }

  public update(userId: string, data: GoogleUserData): Promise<AuthUserRecord> {
    return this.prisma.user.update({ where: { id: userId }, data, select });
  }
}
