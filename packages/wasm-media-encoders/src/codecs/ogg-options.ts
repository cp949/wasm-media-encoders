import { EncoderError } from "../errors";

const MIN_INT = -2147483648;
const MAX_INT = 2147483647;

function getRandomInt() {
  return Math.floor(Math.random() * (MAX_INT - MIN_INT + 1)) + MIN_INT;
}

/** Ogg 컨테이너로 출력하는 코덱이 공유하는 옵션. */
export interface OggOptions {
  /** Ogg 스트림 일련번호. 생략하면 무작위 값을 쓴다. */
  oggSerialNo?: number;
}

/** 일련번호를 검증하고, 생략됐으면 무작위로 정한다. */
export function resolveOggSerialNo(oggSerialNo = getRandomInt()): number {
  // libogg의 serialno는 int라서 부호 있는 32비트 정수만 그대로 전달할 수 있다.
  if (!Number.isInteger(oggSerialNo) || oggSerialNo < MIN_INT || oggSerialNo > MAX_INT) {
    throw new EncoderError("invalid-option", `Invalid Ogg serial number: ${oggSerialNo}`);
  }
  return oggSerialNo;
}
