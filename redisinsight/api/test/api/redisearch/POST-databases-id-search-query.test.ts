import {
  expect,
  describe,
  before,
  Joi,
  deps,
  requirements,
  generateInvalidDataTestCases,
  validateInvalidDataTestCase,
  getMainCheckFn,
  JoiRedisString,
} from '../deps';
const { server, request, constants, rte, localDb } = deps;

// endpoint under test
const endpoint = (instanceId = constants.TEST_INSTANCE_ID) =>
  request(server).post(
    `/${constants.API.DATABASES}/${instanceId}/search/query`,
  );

// input data schema
const dataSchema = Joi.object({
  index: Joi.string().allow('').required(),
  query: Joi.string().allow('').required(),
  format: Joi.string().valid('documents', 'keys'),
  limit: Joi.number().integer(),
  offset: Joi.number().integer(),
}).strict();

const validInputData = {
  index: constants.TEST_SEARCH_HASH_INDEX_1,
  query: '*',
  format: 'keys',
  limit: 10,
  offset: 0,
};

const keysResponseSchema = Joi.object({
  cursor: Joi.number().integer().required(),
  scanned: Joi.number().integer().required(),
  total: Joi.number().integer().required(),
  maxResults: Joi.number().integer().allow(null).required(),
  keys: Joi.array()
    .items(
      Joi.object({
        name: JoiRedisString.required(),
        type: Joi.string(),
      }),
    )
    .required(),
})
  .required()
  .strict(true);

const documentsResponseSchema = Joi.object({
  total: Joi.number().integer().required(),
  offset: Joi.number().integer().required(),
  limit: Joi.number().integer().required(),
  documents: Joi.array()
    .items(
      Joi.object({
        key: JoiRedisString.required(),
        type: Joi.string().allow(null),
        fields: Joi.array()
          .items(
            Joi.object({
              name: Joi.string().required(),
              type: Joi.string().required(),
              value: Joi.string().allow('').required(),
              truncated: Joi.boolean(),
            }),
          )
          .required(),
      }),
    )
    .required(),
  truncated: Joi.boolean().required(),
  executionMs: Joi.number().integer().required(),
  warnings: Joi.array().items(Joi.string()).required(),
})
  .required()
  .strict(true);

const mainCheckFn = getMainCheckFn(endpoint);

describe('POST /databases/:id/search/query', () => {
  requirements('!rte.bigData', 'rte.modules.search');

  before(async () => {
    await rte.data.generateRedisearchIndexes(true);
    await localDb.createTestDbInstance(
      rte,
      {},
      { id: constants.TEST_INSTANCE_ID_2 },
    );
  });

  describe('Main', () => {
    describe('Validation', () => {
      generateInvalidDataTestCases(dataSchema, validInputData).map(
        validateInvalidDataTestCase(endpoint, dataSchema),
      );
    });

    describe('Common', () => {
      [
        {
          name: 'Should return keys (compatibility mode for Browse)',
          data: validInputData,
          responseSchema: keysResponseSchema,
          checkFn: async ({ body }) => {
            expect(body.keys.length).to.eq(10);
            expect(body.cursor).to.eq(10);
            expect(body.scanned).to.eq(10);
            expect(body.total).to.eq(2000);
          },
        },
        {
          name: 'Should return documents with field values',
          data: { ...validInputData, format: 'documents', limit: 3 },
          responseSchema: documentsResponseSchema,
          checkFn: async ({ body }) => {
            expect(body.documents.length).to.eq(3);
            expect(body.documents[0].key).to.be.a('string');
            expect(body.documents[0].fields.length).to.be.greaterThan(0);
          },
        },
      ].map(mainCheckFn);
    });
  });
});
