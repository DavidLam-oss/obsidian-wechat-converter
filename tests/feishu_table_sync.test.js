/*
## 核心功能
验证飞书覆盖更新的表格重建、单元格顺序和异常保护。
## 输入
模拟的临时文档块和目标表格。
## 输出
断言 API 调用顺序和写入内容。
## 定位
飞书块写入单元测试。
## 依赖
Vitest 和 feishu-block-sync。
## 维护规则
表格载荷或单元格写入方式变动时同步更新。
*/
import { describe, expect, it, vi } from 'vitest';
import { buildFeishuCreatePayloadBlocks, insertFeishuBlocksInChunks } from '../services/feishu-block-sync.js';

function text(content) {
  return { block_type: 2, text: { elements: [{ text_run: { content, text_element_style: { bold: true } } }] } };
}

function fixture(rows, columns) {
  const children = Array.from({ length: rows * columns }, () => ({ block_type: 32, children: [] }));
  const table = {
    block_type: 31, children,
    table: { cells: ['old'], property: { row_size: rows, column_size: columns, column_width: [100], merge_info: [] } },
  };
  const cells = children.map((_, index) => ({ block_type: 32, block_id: `cell${index}` }));
  const client = {
    createDocumentBlocks: vi.fn().mockResolvedValue({ children: [{ block_id: 'target' }] }),
    insertTableRow: vi.fn(), insertTableColumn: vi.fn(), updateBlockText: vi.fn(), batchDeleteBlocks: vi.fn(),
    listBlockChildren: vi.fn(async (_doc, id) => id === 'target' ? cells : [{ block_type: 2, block_id: `${id}-default` }]),
  };
  const write = () => insertFeishuBlocksInChunks({
    client, docToken: 'doc', parentId: 'root', startIndex: 3, blocks: [text('before'), table, text('after')], notify: vi.fn(),
  });
  return { client, table, cells, write };
}

describe('Feishu table reconstruction', () => {
  it('expands both axes, preserves surrounding positions, and skips empty cells', async () => {
    const { table, client, write } = fixture(10, 11);
    table.children[11].children = [text('second row'), text('another paragraph')];
    table.children[109].children = [text('last')];
    await write();
    expect(client.createDocumentBlocks.mock.calls).toEqual([
      ['doc', 'root', 3, [text('before')]],
      ['doc', 'root', 4, [{ block_type: 31, table: { property: { row_size: 9, column_size: 9 } } }]],
      ['doc', 'cell11', 1, [text('another paragraph')]],
      ['doc', 'root', 5, [text('after')]],
    ]);
    expect(client.insertTableRow.mock.calls).toEqual([['doc', 'target', 9]]);
    expect(client.insertTableColumn.mock.calls).toEqual([['doc', 'target', 9], ['doc', 'target', 10]]);
    expect(client.listBlockChildren).toHaveBeenCalledTimes(3);
    expect(client.updateBlockText.mock.calls).toEqual([
      ['doc', 'cell11-default', text('second row').text.elements],
      ['doc', 'cell109-default', text('last').text.elements],
    ]);
  });

  it('creates paragraphs when no default paragraph exists', async () => {
    const { client, table, cells, write } = fixture(1, 1);
    table.children[0].children = [text('a')];
    client.listBlockChildren.mockResolvedValueOnce(cells).mockResolvedValueOnce([]);
    await write();
    expect(client.createDocumentBlocks).toHaveBeenCalledWith('doc', 'cell0', 0, [text('a')]);
    expect(client.updateBlockText).not.toHaveBeenCalled();
  });

  it('rejects duplicate destination IDs before writing any cell', async () => {
    const { client, cells, write } = fixture(1, 2);
    cells[1].block_id = cells[0].block_id;
    await expect(write()).rejects.toThrow('单元格不完整');
    expect(client.updateBlockText).not.toHaveBeenCalled();
  });

  it('rejects unsupported merges and missing cells before appending even the preceding paragraph', async () => {
    const { client, table, write } = fixture(1, 2);
    table.table.property.merge_info.push({ col_span: 2 });
    await expect(write()).rejects.toThrow('合并单元格');
    table.children.pop();
    await expect(write()).rejects.toThrow('行列数');
    expect(client.createDocumentBlocks).not.toHaveBeenCalled();
  });

  it('reads the source cell order from IDs and rejects missing paragraphs', () => {
    const source = [
      { block_id: 'doc', block_type: 1, children: ['table'] },
      { block_id: 'table', block_type: 31, table: { cells: ['second', 'first'], property: { row_size: 1, column_size: 2 } } },
      { block_id: 'first', block_type: 32 },
      { block_id: 'second', block_type: 32, children: ['paragraph'] },
      { block_id: 'paragraph', ...text('start') },
    ];
    expect(buildFeishuCreatePayloadBlocks(source, 'doc')[0].children[0].children).toEqual([text('start')]);
    expect(() => buildFeishuCreatePayloadBlocks(source.slice(0, -1), 'doc')).toThrow('内容不完整');
  });
});
