import { Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { AppConfigService } from '../config/app-config.service';
import { PrismaService } from '../prisma/prisma.service';
import { Sep10Service } from './sep10.service';

export interface LoginResult {
  accessToken: string;
  tokenType: string;
  expiresIn: string;
  address: string;
}

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly sep10: Sep10Service,
    private readonly config: AppConfigService,
  ) {}

  /** Verifies the signed challenge, records the wallet and issues a JWT. */
  async login(signedXdr: string): Promise<LoginResult> {
    const { address } = await this.sep10.verifyChallenge(signedXdr);

    await this.prisma.user.upsert({
      where: { address },
      update: {},
      create: { address },
    });

    return {
      accessToken: this.jwt.sign({ sub: address }),
      tokenType: 'Bearer',
      expiresIn: this.config.jwtTtl,
      address,
    };
  }

  async me(address: string): Promise<{ address: string }> {
    const user = await this.prisma.user.findUnique({ where: { address } });
    return { address: user ? user.address : address };
  }

  challenge(address: string): Promise<{ transaction: string; networkPassphrase: string; expiresAt: string }> {
    return this.sep10.createChallenge(address);
  }
}
