// 코덱 옵션 입력 칸을 만드는 도우미.
// 모든 입력에 label과 설명(aria-describedby)을 연결한다. 칸을 `hidden`으로 접으면
// 탭 순서와 보조 기술에서 함께 빠진다.

export interface Field<T> {
  /** label, 입력, 설명을 담은 요소. */
  readonly root: HTMLDivElement;
  readonly control: HTMLInputElement | HTMLSelectElement;
  read(): T;
}

function frame(
  id: string,
  label: string,
  hint: string | undefined,
  control: HTMLInputElement | HTMLSelectElement,
): HTMLDivElement {
  const root = document.createElement("div");
  const labelElement = document.createElement("label");
  labelElement.htmlFor = id;
  labelElement.textContent = label;
  control.id = id;
  root.append(labelElement, control);
  if (hint) {
    const hintElement = document.createElement("p");
    hintElement.id = `${id}-hint`;
    hintElement.className = "hint";
    hintElement.textContent = hint;
    control.setAttribute("aria-describedby", hintElement.id);
    root.append(hintElement);
  }
  return root;
}

export interface NumberFieldSpec {
  id: string;
  label: string;
  hint?: string;
  /**
   * 안내용 범위다. 범위 밖 값도 제출을 막지 않고 라이브러리가 판정하며, 칸에는 `:invalid`로만 표시한다.
   * 그래서 `min`/`max`/`step`은 라이브러리가 받는 값과 같은 집합이어야 한다.
   * 정수만 받는 칸은 `step`을 "1"로 두고(소수를 `:invalid`로 표시), 실수를 받는 칸은 "any"로 둔다.
   * `step`을 증감 단추 간격으로 키우면 유효한 값(예: 6500)이 `:invalid`가 되므로 키우지 않는다.
   */
  min: number;
  max: number;
  step: "1" | "any";
  /** `max` 값을 포함하지 않는다(예: "10 미만"). `max` 속성은 포함하는 범위만 표현해 따로 검사한다. */
  maxExclusive?: boolean;
  /** 생략하면 빈 칸이고, 빈 칸은 옵션을 보내지 않아 라이브러리 기본값이 적용된다. */
  initial?: number;
  placeholder?: string;
}

/**
 * 숫자 입력 칸. 빈 칸은 `undefined`(옵션 생략)다.
 * 숫자로 해석할 수 없는 입력은 `NaN`으로 넘겨 라이브러리가 `invalid-option`으로 거부하게 한다.
 */
export function numberField(spec: NumberFieldSpec): Field<number | undefined> {
  const control = document.createElement("input");
  control.type = "number";
  control.min = String(spec.min);
  control.max = String(spec.max);
  control.step = spec.step;
  if (spec.initial !== undefined) control.value = String(spec.initial);
  if (spec.placeholder) control.placeholder = spec.placeholder;
  // 범위 밖 값은 `:invalid`와 `aria-invalid`로 칸에서 바로 알린다. 제출은 막지 않는다(form `novalidate`).
  const refresh = () => {
    const excluded = spec.maxExclusive && control.valueAsNumber >= spec.max;
    control.setCustomValidity(excluded ? "범위 밖" : "");
    control.setAttribute("aria-invalid", String(!control.validity.valid));
  };
  control.addEventListener("input", refresh);
  return {
    root: frame(spec.id, spec.label, spec.hint, control),
    control,
    read() {
      if (control.validity.badInput) return NaN;
      return control.value.trim() === "" ? undefined : control.valueAsNumber;
    },
  };
}

export interface SelectFieldSpec<V extends string | number> {
  id: string;
  label: string;
  hint?: string;
  /** 키가 값이고 내용이 표시 문구다. 호출 쪽에서 `Record<타입, string>`으로 누락을 검사한다. */
  choices: Record<V, string>;
  initial: V;
}

export function selectField<V extends string | number>(spec: SelectFieldSpec<V>): Field<V> {
  const control = document.createElement("select");
  for (const [value, text] of Object.entries<string>(spec.choices)) {
    control.add(new Option(text, value));
  }
  control.value = String(spec.initial);
  const numeric = typeof spec.initial === "number";
  return {
    root: frame(spec.id, spec.label, spec.hint, control),
    control,
    // 객체 키는 문자열이라 초깃값의 타입에 맞춰 되돌린다.
    read: () => (numeric ? Number(control.value) : control.value) as V,
  };
}
