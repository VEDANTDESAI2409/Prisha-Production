import type {
  ClientSession,
  Collection,
  CountDocumentsOptions,
  Document,
  Filter,
  FindOptions,
  OptionalUnlessRequiredId,
  UpdateFilter,
  WithId,
} from 'mongodb';
import { normalizeMongoError } from './errors';

export interface MongoEntity extends Document {
  _id: string;
}

export type LegacyMongoDocument<T extends MongoEntity> = Omit<WithId<T>, '_id'> & { id: string };

export function toMongoDocument<T extends { id: string }>(
  document: T
): Omit<T, 'id'> & { _id: string } {
  const { id, ...fields } = document;
  return { ...fields, _id: id };
}

export function fromMongoDocument<T extends MongoEntity>(document: WithId<T>): LegacyMongoDocument<T> {
  const { _id, ...fields } = document;
  return { ...fields, id: _id };
}

export function idFilter<T extends MongoEntity>(id: string): Filter<T> {
  return { _id: id } as Filter<T>;
}

export class MongoRepository<T extends MongoEntity> {
  constructor(private readonly collection: Collection<T>) {}

  async create(document: T, session?: ClientSession): Promise<LegacyMongoDocument<T>> {
    try {
      await this.collection.insertOne(document as OptionalUnlessRequiredId<T>, { session });
      return fromMongoDocument(document as WithId<T>);
    } catch (error) {
      throw normalizeMongoError(error);
    }
  }

  async findById(id: string, session?: ClientSession): Promise<LegacyMongoDocument<T> | null> {
    try {
      const document = await this.collection.findOne(idFilter<T>(id), { session });
      return document ? fromMongoDocument(document) : null;
    } catch (error) {
      throw normalizeMongoError(error);
    }
  }

  async findMany(
    filter: Filter<T> = {},
    options: Omit<FindOptions, 'session'> = {},
    session?: ClientSession
  ): Promise<LegacyMongoDocument<T>[]> {
    try {
      const documents = await this.collection
        .find(filter, { ...options, session })
        .toArray();
      return documents.map(document => fromMongoDocument<T>(document));
    } catch (error) {
      throw normalizeMongoError(error);
    }
  }

  async updateById(
    id: string,
    update: UpdateFilter<T>,
    session?: ClientSession
  ): Promise<LegacyMongoDocument<T> | null> {
    try {
      const result = await this.collection.updateOne(
        idFilter<T>(id),
        update,
        { session }
      );
      if (result.matchedCount === 0) return null;
      const updated = await this.collection.findOne(idFilter<T>(id), { session });
      return updated ? fromMongoDocument(updated) : null;
    } catch (error) {
      throw normalizeMongoError(error);
    }
  }

  async deleteById(id: string, session?: ClientSession): Promise<boolean> {
    try {
      const result = await this.collection.deleteOne(idFilter<T>(id), { session });
      return result.deletedCount === 1;
    } catch (error) {
      throw normalizeMongoError(error);
    }
  }

  async count(filter: Filter<T> = {}, session?: ClientSession): Promise<number> {
    try {
      const options: CountDocumentsOptions = { session };
      return await this.collection.countDocuments(filter, options);
    } catch (error) {
      throw normalizeMongoError(error);
    }
  }
}

export function createMongoRepository<T extends MongoEntity>(
  collection: Collection<T>
): MongoRepository<T> {
  return new MongoRepository<T>(collection);
}
