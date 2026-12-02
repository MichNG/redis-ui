import React from 'react'
import { fireEvent, render, screen, waitFor } from 'uiSrc/utils/test-utils'

import { NativeSearchResults, extractTerms } from './NativeSearchResults'

const result = {
  total: 2,
  documents: [
    {
      key: 'demo:product:1',
      type: 'hash',
      ttl: -1,
      fields: [
        { name: 'title', value: 'Wireless Mouse' },
        { name: 'price', value: '120' },
        { name: 'brand', value: 'Acme' },
      ],
    },
    {
      key: 'demo:product:2',
      type: 'hash',
      ttl: null,
      fields: [{ name: 'title', value: 'Wireless Keyboard' }],
    },
  ],
  truncated: false,
  executionMs: 3,
  warnings: [] as string[],
}

describe('NativeSearchResults', () => {
  it('renders document rows and the summary', () => {
    render(
      <NativeSearchResults
        result={result}
        query="wireless"
        indexName="demo-products"
      />,
    )

    expect(screen.getByTestId('native-search-results')).toBeInTheDocument()
    expect(screen.getByTestId('native-search-summary')).toHaveTextContent(
      'Found 2 documents',
    )
    expect(
      screen.getByTestId('native-result-row-demo:product:1'),
    ).toBeInTheDocument()
    expect(
      screen.getByTestId('native-result-row-demo:product:2'),
    ).toBeInTheDocument()
  })

  it('highlights matched terms in field values', () => {
    render(
      <NativeSearchResults
        result={result}
        query="wireless"
        indexName="demo-products"
      />,
    )

    const marks = screen.getAllByTestId('match-highlight')
    expect(marks.length).toBeGreaterThan(0)
    expect(marks[0]).toHaveTextContent(/wireless/i)
  })

  it('expands a row to reveal every field', () => {
    render(
      <NativeSearchResults
        result={result}
        query="wireless"
        indexName="demo-products"
      />,
    )

    expect(
      screen.queryByTestId('native-result-fields-demo:product:1'),
    ).not.toBeInTheDocument()

    fireEvent.click(screen.getByTestId('native-result-expand-demo:product:1'))

    expect(
      screen.getByTestId('native-result-fields-demo:product:1'),
    ).toBeInTheDocument()
    expect(
      screen.getByTestId('native-result-field-demo:product:1-brand'),
    ).toHaveTextContent('Acme')
  })

  it('switches to the text (JSON) view', () => {
    render(
      <NativeSearchResults
        result={result}
        query="wireless"
        indexName="demo-products"
      />,
    )

    fireEvent.click(screen.getByTestId('btn-results-text'))

    expect(screen.getByTestId('native-search-json')).toHaveTextContent(
      'demo:product:1',
    )
  })

  it('shows an error message', () => {
    render(
      <NativeSearchResults result={null} error="boom" query="" indexName="x" />,
    )

    expect(screen.getByTestId('native-search-error')).toHaveTextContent('boom')
  })

  it('copies the key to the clipboard', async () => {
    const writeText = jest.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    })

    render(
      <NativeSearchResults
        result={result}
        query=""
        indexName="demo-products"
      />,
    )

    fireEvent.click(screen.getByTestId('native-result-copy-demo:product:1'))

    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith('demo:product:1'),
    )
  })

  it('extractTerms strips operators, field names and numeric bounds', () => {
    expect(extractTerms('@category:{electronics} wireless')).toEqual([
      'electronics',
      'wireless',
    ])
    expect(extractTerms('@price:[100 500]')).toEqual([])
  })
})
