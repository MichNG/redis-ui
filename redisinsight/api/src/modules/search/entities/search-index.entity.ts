import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { DatabaseEntity } from 'src/modules/database/entities/database.entity';
import {
  SearchFieldDefinition,
  SearchIndexStats,
} from 'src/modules/search/models/native-search.models';

@Entity('search_index')
@Index('IDX_search_index_db_name', ['databaseId', 'name'], { unique: true })
export class SearchIndexEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ nullable: false })
  databaseId: string;

  @ManyToOne(() => DatabaseEntity, { nullable: false, onDelete: 'CASCADE' })
  @JoinColumn({ name: 'databaseId' })
  database: DatabaseEntity;

  @Column({ nullable: false })
  name: string;

  @Column({ nullable: false, default: 'native' })
  engine: string;

  @Column({ nullable: false, type: 'simple-json' })
  prefixes: string[];

  @Column({ nullable: false, default: 'any' })
  keyType: string;

  @Column({ nullable: true, type: 'simple-json' })
  schema?: SearchFieldDefinition[];

  @Column({ nullable: false, default: 'building' })
  status: string;

  @Column({ nullable: true, type: 'simple-json' })
  stats?: SearchIndexStats;

  @Column({ nullable: true, type: 'text' })
  lastError?: string;

  @Column({ nullable: false, default: 1 })
  version: number;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
