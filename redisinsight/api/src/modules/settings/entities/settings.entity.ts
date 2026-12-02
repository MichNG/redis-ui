import { ApiProperty } from '@nestjs/swagger';
import { Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';
import { Expose } from 'class-transformer';
import { DataAsJsonString } from 'src/common/decorators';

/**
 * Per-user application settings.
 *
 * Each RedisInsight identity has its own row: the OIDC `sub` for authenticated
 * deployments, `'1'` (DEFAULT_USER_ID) in single-user mode. This is what makes
 * preferences such as the UI theme independent between users.
 */
@Entity('settings')
@Index('IDX_settings_userId', ['userId'], { unique: true })
export class SettingsEntity {
  @PrimaryGeneratedColumn()
  @Expose()
  id: number;

  @ApiProperty({
    description:
      'Owner of these settings (OIDC subject or the single-user id).',
    type: String,
  })
  @Column({ nullable: false, default: '1' })
  @Expose()
  userId: string;

  @ApiProperty({
    description: 'Applied settings by user.',
    type: String,
  })
  @Column({ nullable: true })
  @DataAsJsonString()
  @Expose()
  data: string;
}
