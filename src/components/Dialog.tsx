import { useRef, type ComponentProps, type MouseEvent } from 'react';

interface DialogProps extends ComponentProps<'dialog'> {
  onDismiss: () => void;
}

// 原生 dialog 的蒙层和内部留白都可能以 dialog 为事件目标。
const isBackdrop = (event: MouseEvent<HTMLDialogElement>) => {
  if (event.target !== event.currentTarget) return false;
  const { left, top, right, bottom } = event.currentTarget.getBoundingClientRect();
  return event.clientX < left || event.clientX >= right || event.clientY < top || event.clientY >= bottom;
};

export const Dialog = ({ onDismiss, ...props }: DialogProps) => {
  const startedOutside = useRef(false);
  return (
    <dialog
      {...props}
      onCancel={(event) => {
        event.preventDefault();
        onDismiss();
      }}
      onPointerDownCapture={(event) => {
        startedOutside.current = event.button === 0 && isBackdrop(event);
      }}
      onClick={(event) => {
        if (startedOutside.current && isBackdrop(event)) onDismiss();
      }}
    />
  );
};
