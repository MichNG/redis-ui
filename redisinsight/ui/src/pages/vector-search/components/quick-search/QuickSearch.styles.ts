import styled from 'styled-components'
import { Col, Row } from 'uiSrc/components/base/layout/flex'

export const Panel = styled(Col)`
  border: 1px solid ${({ theme }) => theme.semantic.color.border.neutral500};
  border-radius: 8px;
  padding: 12px 16px;
  margin-bottom: 12px;
  gap: 8px;
`

export const Controls = styled(Row)`
  gap: 8px;
  align-items: flex-end;
  flex-wrap: wrap;
`

export const Results = styled(Col)`
  max-height: 240px;
  overflow: auto;
  gap: 4px;
`

export const ResultRow = styled(Row)`
  gap: 8px;
  align-items: baseline;
  padding: 2px 0;
  border-bottom: 1px solid
    ${({ theme }) => theme.semantic.color.border.neutral1000};
`

export const FieldInput = styled.div`
  min-width: 200px;
`
