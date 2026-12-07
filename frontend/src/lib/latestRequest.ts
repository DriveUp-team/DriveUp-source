/**
 * 같은 종류의 요청 중 가장 최근 것만 반영하도록 돕는다 (React 와 무관한 순수 로직).
 * - start(): 이전 요청을 취소하고 새 요청의 signal 과 isCurrent() 를 돌려준다.
 * - cancel(): 진행 중 요청을 취소하고, 이미 도착 중인 응답도 무효로 만든다.
 * API 구현이 signal 을 무시하더라도 isCurrent() 검사로 이전 응답이 화면을 덮어쓰지 않는다.
 */
export class LatestRequest {
  private controller: AbortController | null = null;
  private seq = 0;

  get pending(): boolean {
    return this.controller !== null;
  }

  start() {
    this.cancel();
    const controller = new AbortController();
    const id = ++this.seq;
    this.controller = controller;
    return {
      signal: controller.signal,
      isCurrent: () => id === this.seq && !controller.signal.aborted,
      finish: () => {
        if (id === this.seq) this.controller = null;
      },
    };
  }

  cancel() {
    this.seq++;
    this.controller?.abort();
    this.controller = null;
  }
}
