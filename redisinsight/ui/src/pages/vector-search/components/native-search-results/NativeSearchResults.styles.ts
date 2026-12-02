import styled from 'styled-components'

export const Container = styled.div`
  display: flex;
  flex-direction: column;
  min-height: 0;
  height: 100%;
  overflow: hidden;
`

export const Toolbar = styled.div`
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  padding: 6px 8px;
  border-bottom: 1px solid rgba(128, 128, 128, 0.3);
`

export const Summary = styled.span`
  font-size: 12px;
  opacity: 0.85;
`

export const ToolbarActions = styled.div`
  display: flex;
  gap: 6px;
`

export const Error = styled.div`
  margin: 8px;
  padding: 8px 10px;
  border-radius: 4px;
  font-size: 12px;
  background: rgba(198, 40, 40, 0.12);
  border: 1px solid rgba(198, 40, 40, 0.4);
`

export const Empty = styled.div`
  padding: 24px;
  text-align: center;
  font-size: 12px;
  opacity: 0.7;
`

export const TableScroll = styled.div`
  overflow: auto;
  min-height: 0;
`

export const Table = styled.table`
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;

  th,
  td {
    text-align: left;
    padding: 6px 8px;
    border-bottom: 1px solid rgba(128, 128, 128, 0.2);
    vertical-align: top;
  }

  th {
    position: sticky;
    top: 0;
    background: rgba(128, 128, 128, 0.12);
    font-weight: 600;
  }

  mark {
    background: rgba(255, 193, 7, 0.55);
    color: inherit;
    border-radius: 2px;
  }
`

export const RowActions = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  justify-content: flex-end;
`

export const FieldsGrid = styled.div`
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 4px 0;
`

export const Pre = styled.pre`
  margin: 0;
  padding: 10px;
  overflow: auto;
  font-family: monospace;
  font-size: 12px;
  background: rgba(0, 0, 0, 0.06);
`

export const Warnings = styled.div`
  padding: 6px 8px;
  font-size: 11px;
  opacity: 0.75;
  border-top: 1px solid rgba(128, 128, 128, 0.2);
`
