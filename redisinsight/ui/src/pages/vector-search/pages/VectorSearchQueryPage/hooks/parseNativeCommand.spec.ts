import { parseNativeCommand } from './useQuery'

describe('parseNativeCommand (native engine)', () => {
  it('extracts index and query from FT.SEARCH', () => {
    expect(
      parseNativeCommand(
        'FT.SEARCH idx:users @email:example.com LIMIT 0 10',
        '',
      ),
    ).toEqual({ index: 'idx:users', query: '@email:example.com' })
  })

  it('uses the route index for a bare query', () => {
    expect(parseNativeCommand('@email:example.com', 'idx:users')).toEqual({
      index: 'idx:users',
      query: '@email:example.com',
    })
  })

  it('defaults to * when only the index is provided', () => {
    expect(parseNativeCommand('FT.SEARCH idx:users', 'fallback')).toEqual({
      index: 'idx:users',
      query: '*',
    })
  })

  it('rejects unsupported FT commands', () => {
    expect(() => parseNativeCommand('FT.AGGREGATE idx *', 'idx')).toThrow(
      /only FT\.SEARCH/i,
    )
  })
})
