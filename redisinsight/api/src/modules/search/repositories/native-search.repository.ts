import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { SearchIndexEntity } from 'src/modules/search/entities/search-index.entity';
import { SearchDocumentEntity } from 'src/modules/search/entities/search-document.entity';
import {
  ProjectedDocument,
  SearchIndexStats,
} from 'src/modules/search/models/native-search.models';
import { CompiledClause } from 'src/modules/search/native/query-compiler';

@Injectable()
export class NativeSearchRepository {
  constructor(
    @InjectRepository(SearchIndexEntity)
    private readonly indexRepository: Repository<SearchIndexEntity>,
    @InjectRepository(SearchDocumentEntity)
    private readonly documentRepository: Repository<SearchDocumentEntity>,
  ) {}

  public findAllIndexes(): Promise<SearchIndexEntity[]> {
    return this.indexRepository.find({ where: { engine: 'native' } });
  }

  public findIndexes(databaseId: string): Promise<SearchIndexEntity[]> {
    return this.indexRepository.find({
      where: { databaseId },
      order: { createdAt: 'ASC' },
    });
  }

  public findIndex(
    databaseId: string,
    name: string,
  ): Promise<SearchIndexEntity | null> {
    return this.indexRepository.findOneBy({ databaseId, name });
  }

  public findIndexById(id: string): Promise<SearchIndexEntity | null> {
    return this.indexRepository.findOneBy({ id });
  }

  public createIndex(
    databaseId: string,
    data: Partial<SearchIndexEntity>,
  ): Promise<SearchIndexEntity> {
    return this.indexRepository.save(
      this.indexRepository.create({ ...data, databaseId }),
    );
  }

  public saveIndex(index: SearchIndexEntity): Promise<SearchIndexEntity> {
    return this.indexRepository.save(index);
  }

  public async updateStats(
    id: string,
    status: string,
    stats: SearchIndexStats,
    lastError?: string,
  ): Promise<void> {
    await this.indexRepository.update({ id }, { status, stats, lastError });
  }

  public async deleteIndex(id: string): Promise<void> {
    await this.documentRepository.delete({ indexId: id });
    await this.indexRepository.delete({ id });
  }

  public async clearDocuments(indexId: string): Promise<void> {
    await this.documentRepository.delete({ indexId });
  }

  public async upsertDocuments(
    indexId: string,
    documents: ProjectedDocument[],
  ): Promise<void> {
    if (!documents.length) {
      return;
    }

    const entities = documents.map((document) =>
      this.documentRepository.create({ ...document, indexId }),
    );

    await this.documentRepository.upsert(entities, ['indexId', 'keyName']);
  }

  public async deleteDocument(indexId: string, keyName: string): Promise<void> {
    await this.documentRepository.delete({ indexId, keyName });
  }

  public countDocuments(indexId: string): Promise<number> {
    return this.documentRepository.countBy({ indexId });
  }

  public async queryDocuments(
    indexId: string,
    clauses: CompiledClause[],
    offset: number,
    limit: number,
    sort?: { field?: string; dir?: 'asc' | 'desc' },
    rankTerms?: string[],
  ): Promise<[SearchDocumentEntity[], number]> {
    const qb = this.documentRepository
      .createQueryBuilder('doc')
      .where('doc.indexId = :indexId', { indexId });

    clauses.forEach((clause) => {
      qb.andWhere(clause.sql, clause.params);
    });

    const direction: 'ASC' | 'DESC' = sort?.dir === 'desc' ? 'DESC' : 'ASC';
    const field = sort?.field;
    if (field && field !== 'key' && field !== '__key') {
      // Numeric fields are stored in the `numerics` JSON projection. Non-numeric
      // fields yield NULL from json_extract and therefore sort together.
      const safeField = field.replace(/["\\]/g, '');
      qb.orderBy(
        `CAST(json_extract(doc.numerics, '$."${safeField}"') AS REAL)`,
        direction,
      );
      qb.addOrderBy('doc.keyName', 'ASC');
    } else if (field) {
      qb.orderBy('doc.keyName', direction);
    } else if (rankTerms?.length) {
      // Relevance ranking by summed term frequency over the stemmed token
      // stream (GAP-07). Each term contributes how many times it occurs.
      const parts = rankTerms.map((term, index) => {
        qb.setParameter(`rk${index}`, ` ${term} `);
        return `(length(doc.tokens) - length(replace(doc.tokens, :rk${index}, '')))`;
      });
      qb.addOrderBy(parts.join(' + '), 'DESC');
      qb.addOrderBy('doc.keyName', 'ASC');
    } else {
      qb.orderBy('doc.keyName', 'ASC');
    }

    return qb.skip(offset).take(limit).getManyAndCount();
  }

  /**
   * Autocomplete: distinct words (raw, lowercased) starting with `prefix`,
   * ordered by frequency, taken from the projected `text` column (GAP-13).
   */
  public async suggestTokens(
    indexId: string,
    prefix: string,
    limit: number,
  ): Promise<string[]> {
    const normalized = (prefix ?? '').toLowerCase();
    if (!normalized) {
      return [];
    }

    const rows = await this.documentRepository
      .createQueryBuilder('doc')
      .select('doc.text', 'text')
      .where('doc.indexId = :indexId', { indexId })
      .andWhere('doc.text LIKE :pattern', { pattern: `%${normalized}%` })
      .limit(500)
      .getRawMany();

    const counts = new Map<string, number>();
    rows.forEach((row: { text?: string }) => {
      (
        String(row.text ?? '')
          .toLowerCase()
          .match(/[a-z0-9]+/g) ?? []
      ).forEach((word) => {
        if (word.startsWith(normalized) && word.length > normalized.length) {
          counts.set(word, (counts.get(word) ?? 0) + 1);
        }
      });
    });

    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, limit)
      .map(([word]) => word);
  }
}
