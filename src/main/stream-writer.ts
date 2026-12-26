/**
 * 流式文本写入器。
 *
 * 需要它的原因：清单和报告 JSON 都可能是几十 MB（十万级文件的卡），
 * 一次性拼字符串会在内存里留下巨大峰值，所以必须边生成边写。
 *
 * 这里解决的坑：Node 的 WriteStream 如果每写一次就 `once('error')`，
 * 监听器数量会随写入次数线性增长 —— 十万次写入就是十万个监听器，
 * 既触发 MaxListenersExceededWarning，也是实打实的内存泄漏。
 * 正确做法是**只挂一次** error 处理器，把错误存下来，后续写入时抛出去。
 *
 * ⚠️ 背压等待必须同时监听 error / close：磁盘写满时流只会发 error 不再发
 * drain，只等 drain 会让报告/清单写入永远挂起并占住任务锁。
 */
import type { WriteStream } from 'node:fs'

export class StreamWriter {
  private failure: Error | null = null
  private ended = false

  constructor(private readonly stream: WriteStream) {
    stream.on('error', (error: Error) => {
      if (this.failure === null) this.failure = error
    })
  }

  async write(chunk: string): Promise<void> {
    if (this.failure !== null) throw this.failure
    if (this.ended) throw new Error('写入流已关闭')

    if (this.stream.write(chunk)) return

    // 背压：等 drain 再继续，避免把整个文件堆在内存里；
    // 但出错/关闭时不会再有 drain，必须立刻失败而不是永远挂住。
    await new Promise<void>((resolve, reject) => {
      const cleanup = (): void => {
        this.stream.off('drain', onDrain)
        this.stream.off('error', onError)
        this.stream.off('close', onClose)
      }
      const onDrain = (): void => {
        cleanup()
        resolve()
      }
      const onError = (error: Error): void => {
        cleanup()
        reject(error)
      }
      const onClose = (): void => {
        cleanup()
        reject(this.failure ?? new Error('写入流已关闭'))
      }
      this.stream.once('drain', onDrain)
      this.stream.once('error', onError)
      this.stream.once('close', onClose)
    })
    if (this.failure !== null) throw this.failure
  }

  async end(): Promise<void> {
    if (this.ended) return
    this.ended = true
    await new Promise<void>((resolve, reject) => {
      let settled = false
      const cleanup = (): void => {
        this.stream.off('error', onError)
        this.stream.off('close', onClose)
      }
      const finish = (error?: Error): void => {
        if (settled) return
        settled = true
        cleanup()
        if (error !== undefined) reject(error)
        else resolve()
      }
      const onError = (error: Error): void => finish(error)
      const onClose = (): void => finish(this.failure ?? new Error('写入流已关闭'))
      this.stream.once('error', onError)
      this.stream.once('close', onClose)
      this.stream.end(() => {
        finish(this.failure ?? undefined)
      })
    })
  }
}
