import { SettingsRepository } from 'src/modules/settings/repositories/settings.repository';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { SettingsEntity } from 'src/modules/settings/entities/settings.entity';
import { Settings } from 'src/modules/settings/models/settings';
import { classToClass } from 'src/utils';
import { SessionMetadata } from 'src/common/models';
import { DEFAULT_USER_ID } from 'src/common/constants';

/**
 * Settings are stored **per user**.
 *
 * `sessionMetadata.userId` is the OIDC subject for authenticated deployments and
 * `DEFAULT_USER_ID` ('1') in single-user mode. Keying the row by it is what makes
 * preferences (theme, language, ...) independent between users and prevents one
 * user's UI state from being inherited by the next.
 */
export class LocalSettingsRepository extends SettingsRepository {
  constructor(
    @InjectRepository(SettingsEntity)
    private readonly repository: Repository<SettingsEntity>,
  ) {
    super();
  }

  async getOrCreate(sessionMetadata?: SessionMetadata): Promise<Settings> {
    const userId = sessionMetadata?.userId || DEFAULT_USER_ID;
    let entity = await this.repository.findOneBy({ userId });

    if (!entity) {
      try {
        entity = await this.repository.save(this.repository.create({ userId }));
      } catch (e) {
        if (e.code?.startsWith?.('SQLITE_CONSTRAINT')) {
          return this.getOrCreate(sessionMetadata);
        }

        throw e;
      }
    }

    return classToClass(Settings, entity);
  }

  async update(
    sessionMetadata: SessionMetadata,
    settings: Settings,
  ): Promise<Settings> {
    const userId = sessionMetadata?.userId || DEFAULT_USER_ID;
    const entity = classToClass(SettingsEntity, { ...settings, userId });

    await this.repository.save(entity);

    return this.getOrCreate(sessionMetadata);
  }
}
