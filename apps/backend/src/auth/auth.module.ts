import { Module } from "@nestjs/common";
import { DatabaseModule } from "../database/database.module";
import {
  AUTH_CONFIG_SOURCE,
  EnvironmentGoogleOAuthConfigSource
} from "./auth.config";
import { AuthController } from "./auth.controller";
import { AUTH_USER_REPOSITORY, PrismaAuthUserRepository } from "./auth.repository";
import { AuthService } from "./auth.service";
import { AuthenticatedParentGuard } from "./authenticated-parent.guard";
import { GoogleOAuthClient } from "./google-oauth.client";
import { SessionService } from "./session.service";

@Module({
  imports: [DatabaseModule],
  controllers: [AuthController],
  providers: [
    {
      provide: AUTH_CONFIG_SOURCE,
      useClass: EnvironmentGoogleOAuthConfigSource
    },
    { provide: AUTH_USER_REPOSITORY, useClass: PrismaAuthUserRepository },
    GoogleOAuthClient,
    SessionService,
    AuthService,
    AuthenticatedParentGuard
  ],
  exports: [SessionService, AuthenticatedParentGuard]
})
export class AuthModule {}
