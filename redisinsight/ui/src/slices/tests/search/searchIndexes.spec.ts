import reducer, {
  loadCapabilitiesSuccess,
  loadIndexesSuccess,
  searchCapabilitiesSelector,
  searchIndexesSelector,
  initialState,
} from 'uiSrc/slices/search/searchIndexes'

describe('searchIndexes slice', () => {
  it('returns the initial state', () => {
    expect(reducer(undefined, { type: '' })).toEqual(initialState)
  })

  it('stores capabilities', () => {
    const capabilities = {
      engine: 'native' as const,
      supports: { fullText: true },
      limits: {
        maxResults: 500,
        maxScanKeys: 10000,
        maxIndexDocs: 100000,
        maxValueBytes: 8192,
      },
    }

    const state = reducer(initialState, loadCapabilitiesSuccess(capabilities))

    expect(
      searchCapabilitiesSelector({ search: { indexes: state } } as any).data,
    ).toEqual(capabilities)
  })

  it('stores index summaries', () => {
    const indexes = [
      {
        name: 'idx',
        prefixes: ['user:'],
        types: ['text'],
        docs: 1,
        records: 2,
        terms: 3,
        fields: 1,
        engine: 'native' as const,
        status: 'ready' as const,
      },
    ]

    const state = reducer(initialState, loadIndexesSuccess(indexes))

    expect(
      searchIndexesSelector({ search: { indexes: state } } as any).data,
    ).toEqual(indexes)
  })
})
