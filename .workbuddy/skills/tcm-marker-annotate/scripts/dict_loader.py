# 加载 <book>.dict.txt 为词表：HERBS（单味/炮制变体）+ COMBINED（合并药名->展开项）+ FORMULAS（方剂名）。
# 词典路径由调用方传入（profile 的 dict 字段解析而来），本文件不写死任何书。
# 格式：[combined] 段每行 "合并名 = 项1、项2"；[herb] 段每行空格分隔多个药名；
#       [formula] 段每行空格分隔多个方剂名（成方名，整体标 $f{}）；# 注释、空行忽略。
import os


def load_dict(path):
    # 返回 (HERBS:set, COMBINED:dict, FORMULAS:set)
    herbs = set()
    combined = {}
    formulas = set()
    section = None
    with open(path, encoding="utf-8") as f:
        for raw in f:
            line = raw.split("#", 1)[0].strip()
            if not line:
                continue
            if line.startswith("[") and line.endswith("]"):
                section = line[1:-1]
                continue
            if section == "combined":
                if "=" in line:
                    k, v = line.split("=", 1)
                    combined[k.strip()] = [x.strip() for x in v.split("、") if x.strip()]
            elif section == "herb":
                for w in line.split():
                    herbs.add(w)
            elif section == "formula":
                for w in line.split():
                    formulas.add(w)
    return herbs, combined, formulas


def config_path(skill_root, rel):
    # 把 profile 里相对 config/ 的路径解析成绝对路径
    return os.path.join(skill_root, "config", rel)