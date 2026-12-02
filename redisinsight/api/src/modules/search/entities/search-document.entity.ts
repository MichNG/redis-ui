import {
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { SearchIndexEntity } from 'src/modules/search/entities/search-index.entity';
import { StoredSearchField } from 'src/modules/search/models/native-search.models';

@Entity('search_document')
@Index('IDX_search_doc_index_key', ['indexId', 'keyName'], { unique: true })
@Index('IDX_search_doc_index_type', ['indexId', 'keyType'])
export class SearchDocumentEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ nullable: false })
  indexId: string;

  @ManyToOne(() => SearchIndexEntity, { nullable: false, onDelete: 'CASCADE' })
  @JoinColumn({ name: 'indexId' })
  index: SearchIndexEntity;

  @Column({ nullable: false })
  keyName: string;

  @Column({ nullable: false })
  keyType: string;

  @Column({ nullable: true, type: 'int' })
  ttl: number | null;

  @Column({ nullable: true, type: 'int' })
  sizeBytes: number | null;

  @Column({ nullable: false, type: 'simple-json' })
  fields: StoredSearchField[];

  @Column({ nullable: false, type: 'text' })
  text: string;

  @Column({ nullable: false, type: 'text', default: '' })
  tokens: string;

  @Column({ nullable: false, type: 'text', default: '' })
  fieldText: string;

  @Column({ nullable: false, type: 'simple-json' })
  tags: Record<string, string[]>;

  @Column({ nullable: false, type: 'simple-json' })
  numerics: Record<string, number>;

  @Column({ nullable: false, length: 64 })
  hash: string;

  @UpdateDateColumn()
  updatedAt: Date;
}
