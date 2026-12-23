///|
test "quickcheck: receipt classification preserves status precedence" {
  @qc.check(
    (tuple : (Bool, Bool, Bool, Bool, Bool, Bool, Bool, Bool)) => {
      let (
        is_human,
        addressed,
        has_message,
        active,
        failed,
        handled,
        replied,
        stopped,
      ) = tuple
      let result = @orchestration.classify_receipt(
        is_human, addressed, has_message, active, failed, handled, replied, stopped,
      )
      if !is_human || !has_message {
        result is None
      } else if active {
        result ==
        (if addressed { Some(@orchestration.Processing) } else { None })
      } else if failed {
        result == (if addressed { Some(@orchestration.Failed) } else { None })
      } else if handled {
        result == Some(@orchestration.Forwarded)
      } else if replied {
        result ==
        Some(
          if stopped {
            @orchestration.Stopped
          } else {
            @orchestration.Complete
          },
        )
      } else if addressed {
        result == Some(@orchestration.NoReply)
      } else {
        result is None
      }
    },
    count=500,
  )
}
