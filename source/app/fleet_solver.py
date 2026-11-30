"""Fleet-wide integer CP-SAT. One JSON request/result on stdin/stdout; no ESI credentials."""
import json
import sys
import time
from decimal import Decimal, ROUND_HALF_UP
from ortools.sat.python import cp_model


JsonNumber = Decimal


def solve(payload):
    started = time.monotonic()
    rows, capacities = payload['rows'], payload['capacities']
    options = payload.get('options', {})
    if not isinstance(rows, list) or len(rows) > 2000:
        raise ValueError('每次最多计算 2000 份合同')
    if not 1 <= len(capacities) <= 10:
        raise ValueError('本次出发船数须为 1–10')
    required = options.get('stage') == 'accepted'
    budget = options.get('collateralBudget')
    budget = None if budget is None or budget == '' else Decimal(str(budget))
    normalized_count = 0
    def decimal(value):
        nonlocal normalized_count
        number = Decimal(str(value))
        if not number.is_finite() or number < 0:
            raise ValueError('容量、体积、奖励和押金必须是有限非负数')
        if number > 2 ** 60:
            raise ValueError('整数数值范围过大，无法安全求解')
        # User-defined precision: all inputs, including decimal strings, use
        # exactly the same 0.01 resolution before any CP-SAT arithmetic.
        rounded = number.quantize(Decimal('0.01'), rounding=ROUND_HALF_UP)
        if rounded != number:
            normalized_count += 1
        return rounded
    vols = [decimal(c['volume']) for c in rows]
    caps = [decimal(c) for c in capacities]
    rewards = [decimal(c.get('reward', 0)) for c in rows]
    collaterals = [decimal(c.get('collateral', 0)) for c in rows]
    if any(v <= 0 for v in vols):
        raise ValueError('合同体积保留两位小数后必须大于 0')
    if budget is not None:
        budget = decimal(budget)
    ids = [str(c.get('id', c.get('contract_id', ''))) for c in rows]
    if any(not i for i in ids) or len(set(ids)) != len(ids):
        raise ValueError('Contract ID 缺失或重复，请核对合同数据')
    incremental = options.get('stage') == 'remaining'
    required_ids = {str(i) for i in options.get('requiredIds', [])}
    fixed = {str(key): ship for key, ship in options.get('fixedAssignments', {}).items()}
    frozen = options.get('frozenShips', [])
    if not isinstance(frozen, list) or any(type(flag) is not bool for flag in frozen):
        raise ValueError('冻结船只格式无效')
    if any(key not in ids or type(ship) is not int or not 0 <= ship < len(caps) for key, ship in fixed.items()):
        raise ValueError('锁定合同或船只编号无效')
    required_ids.update(fixed)
    if not required_ids.issubset(set(ids)):
        raise ValueError('必须装船的已接受合同不在本次输入中')
    must = [required or i in required_ids for i in ids]
    def scaled(values):
        places = max([max(0, -v.normalize().as_tuple().exponent) for v in values] or [0])
        scale = 10 ** places
        integers = [int(v * scale) for v in values]
        if sum(integers) * len(caps) >= 2 ** 60:
            raise ValueError('整数数值范围过大，无法安全求解')
        return scale, integers
    vs, volume_data = scaled(vols + caps)
    v, cap = volume_data[:len(rows)], volume_data[len(rows):]
    rs, reward = scaled(rewards)
    cs, collateral_data = scaled(collaterals + ([] if budget is None else [budget]))
    collateral = collateral_data[:len(rows)]
    budget_int = None if budget is None else collateral_data[-1]
    objective_reward = [0 if incremental and must[i] else n for i, n in enumerate(reward)]
    budget_collateral = [0 if incremental and must[i] else n for i, n in enumerate(collateral)]
    limit = min(300000, max(100, float(options.get('timeLimit', 4000)))) / 1000
    deadline = time.monotonic() + limit
    phases, assignment = [], None
    reward_proven = volume_proven = order_proven = False
    full_feasible, diagnostic = None, False
    branches = 0

    def group_key(row):
        if options.get('groupRegion'):
            region = str(row.get('originRegion') or '').strip()
            if region and not region.startswith(('未知', 'Unknown')):
                name = region.lower()
                if name in ('tenerifis', 'catch', 'immensea'):
                    return 'area:ualx'
                if name in ('insmother', 'scalding pass'):
                    return 'area:c-j6'
                return 'region:' + name
            return 'unresolved:' + str(row.get('id') or row.get('contract_id') or '')
        return str(row.get('system', ''))

    def build(mandatory):
        model = cp_model.CpModel()
        allowed = options.get('shipSystems', []) if incremental else []
        x = {(i, j): model.new_bool_var(f'x_{i}_{j}') for i in range(len(rows)) for j in range(len(cap)) if v[i] <= cap[j] and (ids[i] not in fixed or fixed[ids[i]] == j) and (j >= len(frozen) or not frozen[j] or fixed.get(ids[i]) == j) and (not options.get('group') or options.get('groupRegion') or j >= len(allowed) or not allowed[j] or str(rows[i].get('system', '')) == allowed[j])}
        for i in range(len(rows)):
            choices = [x[i, j] for j in range(len(cap)) if (i, j) in x]
            model.add(sum(choices) == 1 if mandatory or ids[i] in required_ids else sum(choices) <= 1)
        loads = [sum(v[i] * var for (i, ship), var in x.items() if ship == j) for j in range(len(cap))]
        for j, load in enumerate(loads):
            model.add(load <= cap[j])
        if options.get('group') or options.get('groupRegion'):
            systems = sorted({group_key(c) for c in rows})
            for j in range(len(cap)):
                flags = {s: model.new_bool_var(f'group_{j}_{k}') for k, s in enumerate(systems)}
                model.add(sum(flags.values()) <= 1)
                for (i, ship), var in x.items():
                    if ship == j:
                        model.add(var <= flags[group_key(rows[i])])
        r = sum(objective_reward[i] * var for (i, j), var in x.items())
        total_v = sum(v[i] * var for (i, j), var in x.items())
        total_c = sum(budget_collateral[i] * var for (i, j), var in x.items())
        if budget_int is not None:
            model.add(total_c <= budget_int)
        return model, x, r, total_v, loads

    model, x, total_r, total_v, loads = build(required)
    def run(label, expr):
        nonlocal assignment, branches
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            phases.append({'phase': label, 'status': 'NOT_RUN'})
            return None, None
        model.maximize(expr)
        solver = cp_model.CpSolver()
        solver.parameters.max_time_in_seconds = remaining
        solver.parameters.num_search_workers = 4
        solver.parameters.random_seed = 42
        status = solver.solve(model)
        name = solver.status_name(status)
        record = {'phase': label, 'status': name, 'seconds': solver.wall_time}
        phases.append(record)
        branches += solver.num_branches
        if status in (cp_model.FEASIBLE, cp_model.OPTIMAL):
            picked = [(i, j) for (i, j), var in x.items() if solver.value(var)]
            assert len(picked) == len({i for i, j in picked}), 'Duplicate contract assignment'
            assignment = dict(picked)
            value = solver.value(expr)
            record['valueInteger'] = str(value)
            # Hints are replaced after each phase; they do not constrain the next objective.
            model.clear_hints()
            for (i, j), var in x.items():
                model.add_hint(var, int(assignment.get(i) == j))
            return status, value
        if status == cp_model.MODEL_INVALID:
            raise ValueError('CP-SAT 模型无效：' + solver.solution_info())
        return status, None

    # 我的运输（priority=virtual）：先装尽可能多的虚拟包裹（手动接的快递），再总体积，再总奖励；多船装箱仍为奖励优先
    virtual_first = options.get('priority') == 'virtual' and not incremental and any(i.startswith('vc:') for i in ids)
    volume_first = options.get('priority') == 'volume' and not incremental and not required and not virtual_first
    if virtual_first:
        total_n = sum(var for (i, j), var in x.items() if ids[i].startswith('vc:'))
        status, best_n = run('virtual-count', total_n)
        original_status = phases[-1]['status']
        if status == cp_model.OPTIMAL:
            model.add(total_n == best_n)
            status, best_v = run('volume', total_v)
            if status == cp_model.OPTIMAL:
                volume_proven = True
                model.add(total_v == best_v)
                status, best_r = run('reward', total_r)
    elif volume_first:
        # 多船装箱「最佳装箱」：先让船队总装载体积最大，再在装得一样满的方案里取总奖励最高
        status, best_v = run('volume', total_v)
        original_status = phases[-1]['status']
        if status == cp_model.OPTIMAL:
            volume_proven = True
            model.add(total_v == best_v)
            status, best_r = run('reward', total_r)
    else:
        status, best_r = run('reward', total_r)
        original_status = phases[-1]['status']
    if required:
        full_feasible = assignment is not None
        if status == cp_model.INFEASIBLE:
            # A separate, explicitly partial diagnostic uses the SAME fleet model/objectives.
            # Never report this relaxation as a complete packing of accepted contracts.
            full_feasible, diagnostic = False, True
            model, x, total_r, total_v, loads = build(False)
            status, best_r = run('diagnostic-reward', total_r)
    if status == cp_model.OPTIMAL:
        reward_proven = True
        model.add(total_r == best_r)
        if not (virtual_first or volume_first):
            status, best_v = run('volume', total_v)
        if status == cp_model.OPTIMAL:
            volume_proven = True
            if not (virtual_first or volume_first):
                model.add(total_v == best_v)
            order_proven = True
            if incremental:
                preferred = options.get('preferredShips', [])
                existing_space = sum(v[i] * var for (i, j), var in x.items() if not must[i] and j < len(preferred) and preferred[j])
                status, best_existing = run('existing-free-space', existing_space)
                if status == cp_model.OPTIMAL:
                    model.add(existing_space == best_existing)
                else:
                    order_proven = False
            for j, load in enumerate(loads):
                if not order_proven:
                    break
                status, best_load = run(f'ship-{j+1}', load)
                if status != cp_model.OPTIMAL:
                    order_proven = False
                    break
                model.add(load == best_load)
    assignment = assignment or {}
    used = [0] * len(cap)
    sum_r = sum_v = sum_c = 0
    new_r = new_c = 0
    for i, j in assignment.items():
        used[j] += v[i]
        sum_r += reward[i]
        sum_v += v[i]
        sum_c += collateral[i]
        new_r += objective_reward[i]
        new_c += budget_collateral[i]
    # Independently verify every returned assignment and all integer aggregates.
    assert len(assignment) == len(set(assignment))
    assert all(used[j] <= cap[j] for j in range(len(cap)))
    assert budget_int is None or new_c <= budget_int
    if reward_proven:
        assert new_r == best_r
    if volume_proven:
        assert sum_v == best_v
    if required and full_feasible:
        assert len(assignment) == len(rows)
    if any(p['status'] in ('FEASIBLE', 'OPTIMAL') for p in phases):
        assert required_ids.issubset({ids[i] for i in assignment})
        assert all(assignment[ids.index(key)] == ship for key, ship in fixed.items())
        assert all(not flag or all(ids[i] in fixed for i in assignment if assignment[i] == j) for j, flag in enumerate(frozen))
    if options.get('group') or options.get('groupRegion'):
        assert all(len({group_key(rows[i]) for i in assignment if assignment[i] == j}) <= 1 for j in range(len(cap)))
    def reason(i):
        if v[i] > max(cap):
            return '单份体积超过所有船的实际剩余容量，不可拆分'
        if budget_int is not None and collateral[i] > budget_int:
            return '单份押金超过已启用的船队押金预算'
        if not phases or not any(p['status'] in ('FEASIBLE', 'OPTIMAL') for p in phases):
            return '求解时间内未获得可验证方案，请增加时间重试'
        if diagnostic:
            return '全部已接合同无法同时装船；此合同未安排，仅展示部分装船诊断'
        return '在当前容量、分组及已启用预算约束下未入选；' + ('已证明分层目标最优' if reward_proven and volume_proven and order_proven else '当前可行方案，尚未证明最优')
    # Convert only at the display boundary; all constraints, equalities and checks used integers.
    def display_row(i):
        return dict(rows[i], index=i, esiVolume=rows[i].get('esiVolume', rows[i].get('volume')), volume=float(vols[i]), reward=float(rewards[i]), collateral=float(collaterals[i]))
    ships = [{'capacity': float(caps[j]), 'used': used[j] / vs,
              'system': next((rows[i].get('system', '') for i in assignment if assignment[i] == j), ''),
              'contracts': [display_row(i) for i in assignment if assignment[i] == j]} for j in range(len(cap))]
    complete = reward_proven and volume_proven and order_proven and not diagnostic and (not required or full_feasible)
    result_status = 'INFEASIBLE' if diagnostic or original_status == 'INFEASIBLE' else ('OPTIMAL' if complete else ('FEASIBLE' if assignment or not rows or any(p['status'] in ('FEASIBLE', 'OPTIMAL') for p in phases) else 'UNKNOWN'))
    return {'engine': 'OR-Tools CP-SAT', 'status': result_status, 'stage': 'remaining' if incremental else 'accepted' if required else 'recommendation',
            'newReward': new_r / rs, 'newCollateral': new_c / cs,
            'fullFeasible': full_feasible, 'diagnostic': diagnostic, 'initialStatus': original_status,
            'ships': ships, 'unassigned': [dict(display_row(i), exclusionReason=reason(i)) for i in range(len(rows)) if i not in assignment],
            'reward': sum_r / rs, 'volume': sum_v / vs, 'collateral': sum_c / cs,
            'complete': complete, 'rewardProven': reward_proven and not diagnostic,
            'volumeProven': volume_proven and not diagnostic, 'orderProven': order_proven and not diagnostic,
            'objective': 'fleet-lexicographic', 'priority': 'volume' if volume_first else ('virtual' if virtual_first else 'reward'), 'reason': 'proved' if complete else result_status,
            'nodes': branches, 'elapsed': (time.monotonic() - started) * 1000, 'phases': phases,
            'collateralBudget': None if budget is None else str(budget),
            'normalizedInputCount': normalized_count,
            'decimalPlaces': 2,
            'integerTotals': {'reward': str(sum_r), 'volume': str(sum_v), 'collateral': str(sum_c),
                              'rewardScale': rs, 'volumeScale': vs, 'collateralScale': cs,
                              'shipUsed': [str(n) for n in used]}}


if __name__ == '__main__':
    try:
        request = json.load(sys.stdin, parse_float=JsonNumber)
        print(json.dumps({'result': solve(request)}, default=lambda v: float(v) if isinstance(v, Decimal) else str(v), ensure_ascii=True))
    except Exception as exc:
        print(json.dumps({'error': str(exc)}, ensure_ascii=True))
        sys.exit(1)
