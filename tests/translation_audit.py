"""Offline examples with human labels. A warning counts as a positive detection.
Use this to investigate misses, not to estimate accuracy on the user's papers.
"""
from collections import Counter
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "plugin"))
from latex import check_prose

# Include both flagged and unflagged text. Each pair includes an independent
# judgement about meaning, so improving coverage never requires preserving a bug.
CASES = [
    ("数字变化", True, "The robot moves at 1.2 meters per second.", "机器人以每秒 1.3 米的速度移动。"),
    ("方向反转", True, "The score rose from 12 to 19.", "得分从 19 升至 12。"),
    ("正文未译", True, "We evaluate the policy in the real world with multiple robots.",
     "We evaluate the policy in the real world with multiple robots."),
    ("对象互换", True, "Controller A needed 3 trials and controller B needed 5 trials.",
     "控制器 A 需要 5 次试验，控制器 B 需要 3 次试验。"),
    ("否定丢失", True, "The policy does not improve stability.", "该策略能提高稳定性。"),
    ("单位错译", True, "The delay is 10 milliseconds.", "延迟为 10 秒。"),
    ("数字汉化", False, "After 42 trials, the robot fell.", "四十二次试验后机器人摔倒了。"),
    ("保留缩写", False, "IEEE ICRA IROS RSS CoRL NeurIPS ICML ACM", "IEEE ICRA IROS RSS CoRL NeurIPS ICML ACM"),
    ("调整语序", False, "Apply 30 N from 8 to 11 seconds.", "从 8 到 11 秒施加 30 N。"),
    ("日期转换", False, "August 9, 2022", "2022 年 8 月 9 日"),
    ("正常译文", False, "The robot moves at 1.2 meters per second.", "机器人以每秒 1.2 米的速度移动。"),
]


def audit():
    counts = Counter()
    for label, incorrect, source, translation in CASES:
        segments = [(Path("fixture.tex"), 0, len(source), "a", source)]
        flags = [item["kind"] for item in check_prose(segments, {"a": translation})]
        result = ("TP" if incorrect else "FP") if flags else ("FN" if incorrect else "TN")
        counts[result] += 1
        print(result, label, ", ".join(flags))
    print(dict(counts))
    return counts


if __name__ == "__main__":
    audit()
